import { useCallback, useEffect, useRef, useState } from "react";

export function useElapsedTimer() {
  const [running, setRunning] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [lastElapsedSec, setLastElapsedSec] = useState<number | null>(null);
  const startRef = useRef<number>(0);
  const intervalRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const startTimer = useCallback(() => {
    clearTimer();
    startRef.current = performance.now();
    setElapsedSec(0);
    setRunning(true);
    intervalRef.current = window.setInterval(() => {
      setElapsedSec((performance.now() - startRef.current) / 1000);
    }, 100);
  }, [clearTimer]);

  const stopTimer = useCallback(() => {
    clearTimer();
    const total = (performance.now() - startRef.current) / 1000;
    setElapsedSec(total);
    setLastElapsedSec(total);
    setRunning(false);
    return total;
  }, [clearTimer]);

  return { running, elapsedSec, lastElapsedSec, startTimer, stopTimer };
}
