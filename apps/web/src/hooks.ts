import { useEffect, useRef, useState } from "react";

/** A value kept in localStorage, for access tokens on the device that uses them. */
export function useStoredState(key: string, initial = ""): [string, (v: string) => void] {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? initial);
  useEffect(() => {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  }, [key, value]);
  return [value, setValue];
}

/** Seconds left on a countdown that runs while `running` is true; calls onDone at zero. */
export function useCountdown(seconds: number, running: boolean, onDone: () => void): number {
  const [left, setLeft] = useState(seconds);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (!running) {
      setLeft(seconds);
      return;
    }
    const end = Date.now() + seconds * 1000;
    const t = setInterval(() => {
      const l = (end - Date.now()) / 1000;
      setLeft(l);
      if (l <= 0) {
        clearInterval(t);
        done.current();
      }
    }, 200);
    return () => clearInterval(t);
  }, [running, seconds]);
  return left;
}
