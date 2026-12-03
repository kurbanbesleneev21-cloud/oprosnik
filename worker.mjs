const questions = {"students":[["Условия обучения","Насколько вы довольны состоянием учебных кабинетов и лабораторий?","Хватает ли оборудования и материалов для практических занятий?","Насколько доступны учебники и электронные ресурсы?","Устраивают ли вас условия для самостоятельной работы в колледже?"],["Содержание и организация","Насколько понятно, чему вы должны научиться по своей специальности?","Насколько дисциплины и модули полезны для будущей работы?","Удобно ли составлено расписание занятий?","Насколько равномерно распределена учебная нагрузка?","Своевременно ли вы узнаёте об изменениях в расписании и требованиях?"],["Качество занятий и практики","Насколько понятно преподаватели объясняют материал?","Насколько вам понятны критерии оценивания?","Помогает ли обратная связь улучшать результаты?","Насколько хорошо организована учебная практика?","Насколько задания на производственной практике связаны с вашей специальностью?","Насколько вы довольны качеством обучения в колледже в целом?"]],"teachers":[["Условия работы","Насколько вас устраивает состояние учебных кабинетов и лабораторий?","Достаточно ли оборудования для выполнения образовательной программы?","Насколько доступны учебные и методические материалы?","Насколько удобно пользоваться цифровыми сервисами колледжа?"],["Организация обучения","Насколько удобно составлено расписание занятий?","Насколько равномерно распределена ваша учебная нагрузка?","Насколько своевременно вы получаете информацию об изменениях?","Насколько удобно планировать работу по дисциплинам и модулям?","Насколько слаженно преподаватели взаимодействуют при реализации программы?"],["Поддержка и практика","Насколько доступна методическая помощь при подготовке занятий?","Насколько вас устраивают возможности повышения квалификации?","Насколько понятен порядок оценки результатов обучения?","Насколько хорошо организована учебная практика?","Насколько хорошо колледж взаимодействует с организациями, где проходит производственная практика?","Насколько вы довольны условиями и организацией обучения в целом?"]]};
const labels = ['Совсем не устраивает','Скорее не устраивает','Устраивает частично','Скорее устраивает','Полностью устраивает','Не могу оценить'];
const api = 'https://cloud-api.yandex.net/v1/disk/resources';
const json = (body, status = 200) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}});

function readName(value) {
  if (typeof value !== 'string' || value.length > 80) return null;
  const name = value.trim().replace(/ +/g, ' ');
  return /^\p{L}[\p{L}\p{M} .’'\-]*$/u.test(name) ? name : null;
}

async function readSubmission(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let text = '', size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) { await reader.cancel(); return null; }
      text += decoder.decode(value, {stream:true});
    }
    const data = JSON.parse(text + decoder.decode());
    if (!data || !Object.hasOwn(questions, data.role) || typeof data.id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.id) ||
      !Array.isArray(data.answers) || typeof data.comment !== 'string' || data.comment.length > 1000) return null;
    const lastName = readName(data.participant?.lastName);
    const firstName = readName(data.participant?.firstName);
    const patronymic = readName(data.participant?.patronymic);
    if (!lastName || !firstName || !patronymic) return null;
    const items = questions[data.role].flatMap(([section, ...titles]) => titles.map(question => ({section, question})));
    if (data.answers.length !== items.length ||
      !data.answers.every(value => Number.isInteger(value) && value >= 0 && value < labels.length)) return null;
    return {
      id: data.id, role: data.role, submittedAt: new Date().toISOString(),
      participant: {lastName, firstName, patronymic},
      answers: items.map((item, index) => {
        const value = data.answers[index];
        return {...item, score: value === 5 ? null : value + 1, answer: labels[value]};
      }),
      comment: data.comment.trim()
    };
  } catch { return null; }
}

async function save(record, token) {
  const signal = AbortSignal.timeout(18000);
  const headers = {Authorization: 'OAuth ' + token};
  const query = new URLSearchParams({path:'app:/'+record.role+'-'+record.id+'.json', overwrite:'true'});
  const link = await fetch(api + '/upload?' + query, {headers, signal, redirect:'error'});
  if (!link.ok) return false;
  const {href} = await link.json();
  const url = new URL(href);
  if (url.protocol !== 'https:' || !['yandex.net','yandex.ru'].some(domain =>
    url.hostname === domain || url.hostname.endsWith('.' + domain))) return false;
  const uploaded = await fetch(url, {
    method:'PUT', headers:{'Content-Type':'application/json; charset=utf-8'},
    body: JSON.stringify(record, null, 2), signal, redirect:'error'
  });
  return uploaded.status === 201 || uploaded.status === 200 || uploaded.status === 204;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = env.YANDEX_DISK_TOKEN?.trim();
    if (request.method === 'GET' && url.pathname === '/api/status') return json({configured:Boolean(token)});
    if (request.method !== 'POST' || url.pathname !== '/api/responses') return json({code:'not_found'}, 404);
    if (request.headers.get('Origin') && request.headers.get('Origin') !== url.origin) return json({code:'forbidden'}, 403);
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return json({code:'invalid'}, 415);
    if (!token) return json({code:'not_configured'}, 503);
    const record = await readSubmission(request);
    if (!record) return json({code:'invalid'}, 400);
    try {
      if (await save(record, token)) return json({saved:true}, 201);
    } catch { /* The browser can retry the same submission. */ }
    return json({code:'storage_unavailable'}, 502);
  }
};
