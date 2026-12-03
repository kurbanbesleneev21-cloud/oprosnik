import api from '../worker.mjs';

export function GET(request) {
  return api.fetch(request, process.env);
}
