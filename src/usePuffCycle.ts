import { useRef, useState, useCallback, useEffect } from 'react';
import type { HandPoint } from './useTracking';

export type PuffPhase = 'SIAP' | 'ISAP' | 'EMBUS' | 'SELESAI';

export interface PuffState {
  phase: PuffPhase;
  count: number;
  d: number | null;
  buka: number | null;
  bar: number; // 0..1
  hint: string;
  emberGlow: number; // 0..1
  emberPulse: number;
  showCigarette: boolean;
  sessionDone: boolean;
}

export interface PuffInputs {
  pinch: boolean;
  hand: HandPoint[] | null;
  mouthCenter: HandPoint | null;
  lip13: HandPoint | null;
  lip14: HandPoint | null;
  corner61: HandPoint | null;
  corner291: HandPoint | null;
  palm: number | null;
}

interface PuffInternal {
  phase: PuffPhase;
  count: number;
  phaseStart: number;
  inhaleElapsed: number;
  handLostSince: number | null;
  exhaleStart: number;
  smokeStart: number | null;
  smokeElapsed: number;
}

function dist(a: HandPoint, b: HandPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function anchorCigarette(hand: HandPoint[]): HandPoint {
  const a = hand[7];
  const b = hand[11];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function usePuffCycle() {
  const internalRef = useRef<PuffInternal>({
    phase: 'SIAP',
    count: 0,
    phaseStart: performance.now(),
    inhaleElapsed: 0,
    handLostSince: null,
    exhaleStart: 0,
    smokeStart: null,
    smokeElapsed: 0,
  });

  const [pub, setPub] = useState<PuffState>({
    phase: 'SIAP',
    count: 0,
    d: null,
    buka: null,
    bar: 0,
    hint: 'Dekatkan rokok ke mulut',
    emberGlow: 0,
    emberPulse: 0,
    showCigarette: true,
    sessionDone: false,
  });

  const reset = useCallback(() => {
    internalRef.current = {
      phase: 'SIAP',
      count: 0,
      phaseStart: performance.now(),
      inhaleElapsed: 0,
      handLostSince: null,
      exhaleStart: 0,
      smokeStart: null,
      smokeElapsed: 0,
    };
    setPub({
      phase: 'SIAP',
      count: 0,
      d: null,
      buka: null,
      bar: 0,
      hint: 'Dekatkan rokok ke mulut',
      emberGlow: 0,
      emberPulse: 0,
      showCigarette: true,
      sessionDone: false,
    });
  }, []);

  /**
   * Dipanggil setiap frame. Mengembalikan aksi untuk render:
   * - phase
   * - showCigarette
   * - emberGlow / emberPulse
   * - mouthSmoke: apakah harus spawn partikel mulut frame ini
   */
  const update = useCallback((inputs: PuffInputs, now: number) => {
    const s = internalRef.current;
    const dt = Math.min(0.1, (now - s.phaseStart) / 1000);
    s.phaseStart = now;

    const { pinch, hand, mouthCenter, lip13, lip14, corner61, corner291, palm } = inputs;

    // hitung d
    let d: number | null = null;
    if (hand && mouthCenter && palm && palm > 0) {
      const anchor = anchorCigarette(hand);
      d = dist(anchor, mouthCenter) / palm;
    }

    // buka
    let buka: number | null = null;
    if (lip13 && lip14 && corner61 && corner291) {
      const lipGap = dist(lip13, lip14);
      const mouthW = dist(corner61, corner291);
      if (mouthW > 0) buka = lipGap / mouthW;
    }

    let showCigarette = true;
    let emberGlow = 0;
    let emberPulse = 0;
    let mouthSmoke = false;
    let hint = '';
    let bar = 0;

    switch (s.phase) {
      case 'SIAP': {
        hint = 'Dekatkan rokok ke mulut';
        if (pinch && d !== null && d < 0.8) {
          s.phase = 'ISAP';
          s.inhaleElapsed = 0;
          s.handLostSince = null;
        }
        break;
      }
      case 'ISAP': {
        // tangan hilang < 0.7 detik diabaikan
        if (!hand) {
          if (s.handLostSince === null) s.handLostSince = now;
          if (now - s.handLostSince > 700) {
            s.phase = 'SIAP';
            s.handLostSince = null;
            s.inhaleElapsed = 0;
            break;
          }
        } else {
          s.handLostSince = null;
          s.inhaleElapsed += dt;
        }

        bar = Math.min(1, s.inhaleElapsed / 2);
        emberGlow = Math.min(1, s.inhaleElapsed / 2);
        emberPulse = 0.5 + 0.5 * Math.sin(now / 90);

        if (bar >= 1) {
          hint = 'Turunkan tangan';
          // tetap di ISAP sampai d > 1.2 (sesudah 1 detik) -> EMBUS
          if (d !== null && d > 1.2) {
            s.phase = 'EMBUS';
            s.exhaleStart = now;
            s.smokeStart = null;
            s.smokeElapsed = 0;
          }
        } else if (s.inhaleElapsed < 1) {
          if (d !== null && d > 1.2) {
            s.phase = 'SIAP';
            s.inhaleElapsed = 0;
          }
        } else {
          if (d !== null && d > 1.2) {
            s.phase = 'EMBUS';
            s.exhaleStart = now;
            s.smokeStart = null;
            s.smokeElapsed = 0;
          }
        }
        break;
      }
      case 'EMBUS': {
        showCigarette = false;
        hint = 'Embuskan';
        // asap mulai saat buka > 0.08, atau otomatis setelah 1.5 detik
        if (s.smokeStart === null) {
          const elapsed = (now - s.exhaleStart) / 1000;
          if ((buka !== null && buka > 0.08) || elapsed >= 1.5) {
            s.smokeStart = now;
            s.smokeElapsed = 0;
          }
        } else {
          s.smokeElapsed += dt;
          mouthSmoke = true;
          if (s.smokeElapsed >= 2.5) {
            s.count += 1;
            if (s.count >= 6) {
              s.phase = 'SELESAI';
              hint = 'Sesi selesai';
            } else {
              s.phase = 'SIAP';
              s.inhaleElapsed = 0;
              s.handLostSince = null;
              hint = 'Dekatkan rokok ke mulut';
            }
          }
        }
        break;
      }
      case 'SELESAI': {
        showCigarette = false;
        hint = 'Sesi selesai';
        break;
      }
    }

    // publikasikan state (dibatasi via perbandingan sederhana)
    setPub((prev) => {
      const next: PuffState = {
        phase: s.phase,
        count: s.count,
        d,
        buka,
        bar,
        hint,
        emberGlow,
        emberPulse,
        showCigarette,
        sessionDone: s.phase === 'SELESAI',
      };
      // hindari rerender berlebihan jika sama persis
      if (
        prev.phase === next.phase &&
        prev.count === next.count &&
        prev.bar === next.bar &&
        prev.hint === next.hint &&
        prev.showCigarette === next.showCigarette &&
        prev.sessionDone === next.sessionDone &&
        prev.d === next.d &&
        prev.buka === next.buka
      ) {
        return prev;
      }
      return next;
    });

    return { phase: s.phase, mouthSmoke, showCigarette, emberGlow, emberPulse };
  }, []);

  // reset saat mount
  useEffect(() => {
    reset();
  }, [reset]);

  return { pub, update, reset };
}
