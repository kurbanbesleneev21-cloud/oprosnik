import api from '../../worker.mjs';

export default function survey(request) {
  return api.fetch(request, process.env);
}

export const config = {
  path: ['/api/status', '/api/responses', '/api/report']
};
