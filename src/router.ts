import { createRouter, createWebHistory } from "vue-router";
import BookshelfView from "./views/BookshelfView.vue";
import OfflineCacheView from "./views/OfflineCacheView.vue";
import ReaderView from "./views/ReaderView.vue";
import SeriesView from "./views/SeriesView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/",
      name: "bookshelf",
      component: BookshelfView,
    },
    {
      path: "/series/:series",
      name: "series",
      component: SeriesView,
      props: true,
    },
    {
      path: "/cache",
      name: "cache",
      component: OfflineCacheView,
    },
    {
      path: "/read/:series/:vol",
      name: "reader",
      component: ReaderView,
      props: true,
    },
  ],
});
