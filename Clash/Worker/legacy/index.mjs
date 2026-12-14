export default {
  fetch(request, env) {
    return env.KUYVUB_WORKER.fetch(request);
  },
};
