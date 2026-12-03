import api from '../worker.mjs';

export function POST(request) {
  return api.fetch(request, process.env);
}
