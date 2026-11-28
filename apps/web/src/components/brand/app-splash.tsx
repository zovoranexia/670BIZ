'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { BrandLoader } from './brand-loader';

const KEY = '670biz:splash-seen';

/**
 * First-load splash: shows the logo animation once per browser session while the
 * app hydrates, then fades out. Skipped when already seen this session.
 */
export function AppSplash({ minMs = 1900 }: { minMs?: number }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let seen = false;
    try {
      seen = sessionStorage.getItem(KEY) === '1';
    } catch {
      /* storage blocked: treat as unseen but do not persist */
    }
    if (seen) return;
    setVisible(true);
    const timer = window.setTimeout(() => {
      setVisible(false);
      try {
        sessionStorage.setItem(KEY, '1');
      } catch {
        /* ignore */
      }
    }, minMs);
    return () => window.clearTimeout(timer);
  }, [minMs]);

  return <AnimatePresence>{visible ? <BrandLoader key="splash" variant="fullscreen" size={112} /> : null}</AnimatePresence>;
}
