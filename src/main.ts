import { createApp } from "vue";
import App from "./App.vue";
import { emitAuthExpired, watchReader } from "./lib/api.ts";
import { router } from "./router.ts";
import "./styles/main.css";

watchReader();
const app = createApp(App);
app.use(router);
app.mount("#app");

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data as { type?: string } | null;
    if (data?.type === "AUTH_EXPIRED") {
      emitAuthExpired();
    }
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}
