export default {
  worker: {
    name: "mihomo-2yaml",
    entrypoint: "./index.mjs",
    compatibilityDate: "2026-12-14",
    workersDev: true,
    previewUrls: false,
    env: {
      KUYVUB_WORKER: { type: "worker", worker: "profiles4kuyvub" },
    },
  },
};
