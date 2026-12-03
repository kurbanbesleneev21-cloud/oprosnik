const questions = {"students":[["Условия обучения","Насколько вы довольны состоянием учебных кабинетов и лабораторий?","Хватает ли оборудования и материалов для практических занятий?","Насколько доступны учебники и электронные ресурсы?","Устраивают ли вас условия для самостоятельной работы в колледже?"],["Содержание и организация","Насколько понятно, чему вы должны научиться по своей специальности?","Насколько дисциплины и модули полезны для будущей работы?","Удобно ли составлено расписание занятий?","Насколько равномерно распределена учебная нагрузка?","Своевременно ли вы узнаёте об изменениях в расписании и требованиях?"],["Качество занятий и практики","Насколько понятно преподаватели объясняют материал?","Насколько вам понятны критерии оценивания?","Помогает ли обратная связь улучшать результаты?","Насколько хорошо организована учебная практика?","Насколько задания на производственной практике связаны с вашей специальностью?","Насколько вы довольны качеством обучения в колледже в целом?"]],"teachers":[["Условия работы","Насколько вас устраивает состояние учебных кабинетов и лабораторий?","Достаточно ли оборудования для выполнения образовательной программы?","Насколько доступны учебные и методические материалы?","Насколько удобно пользоваться цифровыми сервисами колледжа?"],["Организация обучения","Насколько удобно составлено расписание занятий?","Насколько равномерно распределена ваша учебная нагрузка?","Насколько своевременно вы получаете информацию об изменениях?","Насколько удобно планировать работу по дисциплинам и модулям?","Насколько слаженно преподаватели взаимодействуют при реализации программы?"],["Поддержка и практика","Насколько доступна методическая помощь при подготовке занятий?","Насколько вас устраивают возможности повышения квалификации?","Насколько понятен порядок оценки результатов обучения?","Насколько хорошо организована учебная практика?","Насколько хорошо колледж взаимодействует с организациями, где проходит производственная практика?","Насколько вы довольны условиями и организацией обучения в целом?"]]};
const labels = ['Совсем не устраивает','Скорее не устраивает','Устраивает частично','Скорее устраивает','Полностью устраивает','Не могу оценить'];
const api = 'https://cloud-api.yandex.net/v1/disk/resources';
const json = (body, status = 200) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}});
const responseFile = /^(students|teachers)-(?:[a-f0-9-]{36}\.json|[0-9]{20}\.docx)$/;
const testIds = new Set([
  '2176761d-63f2-4399-ac01-00d3f05054e8',
  '020bb65b-6896-48a8-9e16-7d76db7423ca',
  'c04f52bf-ba9a-410a-89a6-eb3d49524dfc'
]);

function diskUrl(href) {
  const url = new URL(href);
  if (url.protocol !== 'https:' || !['yandex.net','yandex.ru'].some(domain =>
    url.hostname === domain || url.hostname.endsWith('.' + domain))) throw new Error('Invalid Disk URL');
  return url;
}

async function diskJson(endpoint, query, token, signal) {
  const response = await fetch(api + endpoint + '?' + new URLSearchParams(query), {
    headers:{Authorization:'OAuth ' + token}, signal, redirect:'error'
  });
  if (!response.ok) throw new Error('Disk API request failed');
  return response.json();
}

async function matchesReportKey(request, key) {
  const supplied = request.headers.get('Authorization') ?? '';
  if (!supplied.startsWith('Bearer ') || supplied.length > 200) return false;
  const encoder = new TextEncoder();
  const digest = value => crypto.subtle.digest('SHA-256', encoder.encode(value));
  const [a, b] = await Promise.all([digest(supplied.slice(7)), digest(key)]);
  const expected = new Uint8Array(b);
  let mismatch = 0;
  new Uint8Array(a).forEach((value, index) => { mismatch |= value ^ expected[index]; });
  return mismatch === 0;
}

async function report(request, token, key) {
  if (!token || !key) return json({code:'not_configured'}, 503);
  if (!await matchesReportKey(request, key)) return json({code:'unauthorized'}, 401);
  const offset = Number(new URL(request.url).searchParams.get('offset') ?? '0');
  if (!Number.isSafeInteger(offset) || offset < 0) return json({code:'invalid'}, 400);
  const limit = 8;
  const signal = AbortSignal.timeout(18000);
  try {
    const {_embedded: folder} = await diskJson('', {path:'app:/', sort:'name', limit, offset}, token, signal);
    const files = folder.items.filter(file => file.type === 'file' && responseFile.test(file.name)
      && ![...testIds].some(id => file.name.endsWith(id + '.json') || file.name.endsWith(surveyNumber(id) + '.docx')));
    const entries = await Promise.all(files.map(async ({name}) => {
      const {href} = await diskJson('/download', {path:'app:/' + name}, token, signal);
      const response = await fetch(diskUrl(href), {signal, redirect:'error'});
      if (!response.ok) throw new Error('Could not read survey response');
      const record = name.endsWith('.docx') ? readSurveyDocument(await response.arrayBuffer()) : await response.json();
      if (!record) return null;
      const {id, role, submittedAt, answers, comment} = record;
      if (!Object.hasOwn(questions, role) || !Array.isArray(answers) || !answers.length) return null;
      return {role, submittedAt, number:typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) ? surveyNumber(id) : null,
        comment:typeof comment === 'string' ? comment : '', answers:answers.map(({question, score, answer}) => ({question, score, answer}))};
    }));
    return json({
      entries:entries.filter(Boolean),
      skipped:entries.filter(entry => !entry).length,
      nextOffset:offset + folder.items.length < folder.total && folder.items.length ? offset + folder.items.length : null
    });
  } catch {
    return json({code:'storage_unavailable'}, 502);
  }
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
    const items = questions[data.role].flatMap(([section, ...titles]) => titles.map(question => ({section, question})));
    if (data.answers.length !== items.length ||
      !data.answers.every(value => Number.isInteger(value) && value >= 0 && value < labels.length)) return null;
    return {
      id: data.id, role: data.role, submittedAt: new Date().toISOString(),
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
  const query = new URLSearchParams({path:'app:/'+record.role+'-'+surveyNumber(record.id)+'.docx', overwrite:'true'});
  const link = await fetch(api + '/upload?' + query, {headers, signal, redirect:'error'});
  if (!link.ok) return false;
  const {href} = await link.json();
  const url = diskUrl(href);
  const uploaded = await fetch(url, {
    method:'PUT', headers:{'Content-Type':docxType},
    body:surveyDocument(record), signal, redirect:'error'
  });
  return uploaded.status === 201 || uploaded.status === 200 || uploaded.status === 204;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = env.YANDEX_DISK_TOKEN?.trim();
    if (request.method === 'GET' && url.pathname === '/api/status') return json({configured:Boolean(token)});
    if (request.method === 'GET' && url.pathname === '/api/report') return report(request, token, env.REPORT_ACCESS_KEY?.trim());
    if (request.method !== 'POST' || url.pathname !== '/api/responses') return json({code:'not_found'}, 404);
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return json({code:'forbidden'}, 403);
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
import {docxType, readSurveyDocument, surveyDocument, surveyNumber} from './docx.mjs';

