'use client';

import { useReportWebVitals } from 'next/web-vitals';

export function Vitals() {
  useReportWebVitals((m) => {
    const body = JSON.stringify({ name: m.name, value: m.value, rating: m.rating, path: location.pathname });
    navigator.sendBeacon('/api/vitals', body);
  });
  return null;
}
