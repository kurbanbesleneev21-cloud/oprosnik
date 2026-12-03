import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
const source = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const logo = await readFile(new URL('./logo.jpg', import.meta.url));
const page = source.replaceAll('src="logo.jpg"', 'src="data:image/jpeg;base64,' + logo.toString('base64') + '"');
const worker = await readFile(new URL('./worker.mjs', import.meta.url), 'utf8');
const directory = new URL('./dist/server/', import.meta.url);
await mkdir(directory, {recursive:true});
await copyFile(new URL('./docx.mjs', import.meta.url), new URL('docx.mjs', directory));
await writeFile(new URL('index.js', directory), worker.replace('export default {', 'const apiHandler = {') +
  '\nconst page = ' + JSON.stringify(page) + ';\n' +
  `export default {
    fetch(request, env) {
      if (request.method === 'GET' && new URL(request.url).pathname === '/') {
        return new Response(page, {headers:{'Content-Type':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff'}});
      }
      return apiHandler.fetch(request, env);
    }
  };\n`);
const staticDirectory = new URL('./dist/public/', import.meta.url);
await mkdir(staticDirectory, {recursive:true});
await writeFile(new URL('index.html', staticDirectory), page);
await writeFile(new URL('report.html', staticDirectory), await readFile(new URL('./report.html', import.meta.url)));
