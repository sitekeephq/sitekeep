import { useEffect, useState } from "react";
import { queuedWrites, subscribeQueue, type QueuedWrite } from "./queue";

/** Whether the browser says it is online (navigator.onLine, online / offline events). */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** The current user's queued writes, kept up to date. */
export function useOfflineQueue(): QueuedWrite[] {
  const [items, setItems] = useState<QueuedWrite[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void queuedWrites().then(
        (rows) => alive && setItems(rows),
        () => undefined,
      );
    load();
    const off = subscribeQueue(load);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return items;
}
