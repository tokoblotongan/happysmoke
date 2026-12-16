import { useRef, useState, useCallback, useEffect } from 'react';
import type { HandPoint } from './useTracking';

export type PuffPhase = 'SIAP' | 'ISAP' | 'EMBUS' | 'SELESAI';

export interface PuffState {
  phase: PuffPhase;
  count: number;
  d: number | null;
  buka: number | null;
  lama: number;
  tebal: number;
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
  smokeBusy: boolean;
}

export interface ExhaleCommand {
  duration: number;
  thickness: number;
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
  exhaleDuration: number;
  sawSmokeBusy: boolean;
  mouthOpenTime: number;
  mouthClosedTime: number;
  smokeStopCalled: boolean;
}

function dist(a: HandPoint, b: HandPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function anchorCigarette(hand: HandPoint[]): HandPoint {
  const a = hand[7];
  const b = hand[11];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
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
    exhaleDuration: 0,
    sawSmokeBusy: false,
    mouthOpenTime: 0,
    mouthClosedTime: 0,
    smokeStopCalled: false,
  });

  const [pub, setPub] = useState<PuffState>({
    phase: 'SIAP',
    count: 0,
    d: null,
    buka: null,
    lama: 0,
    tebal: 0,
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
      exhaleDuration: 0,
      sawSmokeBusy: false,
      mouthOpenTime: 0,
      mouthClosedTime: 0,
      smokeStopCalled: false,
    };
    setPub({
      phase: 'SIAP',
      count: 0,
      d: null,
      buka: null,
      lama: 0,
      tebal: 0,
      bar: 0,
      hint: 'Dekatkan rokok ke mulut',
      emberGlow: 0,
      emberPulse: 0,
      showCigarette: true,
      sessionDone: false,
    });
  }, []);

  /**
   * Dipanggil setiap frame. Mengembalikan aksi untuk render dan kontrol asap:
   * - phase
   * - showCigarette
   * - emberGlow / emberPulse
   * - exhaleCmd: perintah panggil smoke.exhale(...) SEKALI saat embusan mulai
   * - stopCmd: perintah panggil smoke.stop() SEKALI saat mulut terbuka >= 0.8s lalu tertutup 0.5s
   */
  const update = useCallback((inputs: PuffInputs, now: number) => {
    const s = internalRef.current;
    const dt = Math.min(0.1, Math.max(0, (now - s.phaseStart) / 1000));
    s.phaseStart = now;

    const {
      pinch,
      hand,
      mouthCenter,
      lip13,
      lip14,
      corner61,
      corner291,
      palm,
      smokeBusy,
    } = inputs;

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
    let exhaleCmd: ExhaleCommand | null = null;
    let stopCmd = false;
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
          s.inhaleElapsed = Math.min(4, s.inhaleElapsed + dt);
        }

        bar = Math.min(1, s.inhaleElapsed / 4);
        emberGlow = bar;
        emberPulse = 0.5 + 0.5 * Math.sin(now / 90);
        hint = bar >= 1 ? 'Turunkan tangan' : 'Tarik napas pelan...';

        if (d !== null && d > 1.2) {
          if (s.inhaleElapsed < 1) {
            s.phase = 'SIAP';
            s.inhaleElapsed = 0;
          } else {
            s.phase = 'EMBUS';
            s.exhaleStart = now;
            s.smokeStart = null;
            s.smokeElapsed = 0;
            s.exhaleDuration = 0;
            s.sawSmokeBusy = false;
            s.mouthOpenTime = 0;
            s.mouthClosedTime = 0;
            s.smokeStopCalled = false;
          }
        }
        break;
      }
      case 'EMBUS': {
        showCigarette = false;
        hint = 'Embuskan perlahan...';
        const lamaCur = Math.min(4, s.inhaleElapsed);
        const tebalCur = clamp((lamaCur - 1) / 3, 0, 1);
        const isOpen = buka !== null && buka > 0.08;

        // asap mulai saat buka > 0.08, atau otomatis setelah 1.5 detik
        if (s.smokeStart === null) {
          const elapsed = (now - s.exhaleStart) / 1000;
          if (isOpen || elapsed >= 1.5) {
            const duration = 1.5 + 2 * tebalCur;
            s.smokeStart = now;
            s.smokeElapsed = 0;
            s.exhaleDuration = duration;
            s.sawSmokeBusy = false;
            s.mouthOpenTime = isOpen ? dt : 0;
            s.mouthClosedTime = 0;
            s.smokeStopCalled = false;
            exhaleCmd = { duration, thickness: tebalCur };
          }
        } else {
          s.smokeElapsed += dt;
          if (smokeBusy) {
            s.sawSmokeBusy = true;
          }

          if (isOpen) {
            s.mouthOpenTime += dt;
            s.mouthClosedTime = 0;
          } else if (s.mouthOpenTime >= 0.8 && !s.smokeStopCalled) {
            s.mouthClosedTime += dt;
            if (s.mouthClosedTime >= 0.5) {
              s.smokeStopCalled = true;
              stopCmd = true;
            }
          }

          const finishedBySmoke = s.sawSmokeBusy && !smokeBusy;
          const finishedFallback =
            !s.sawSmokeBusy && s.smokeElapsed >= s.exhaleDuration + 0.2;
          const stuckNoMouth =
            !mouthCenter && s.smokeElapsed >= s.exhaleDuration + 3.5;

          if (finishedBySmoke || finishedFallback || stuckNoMouth) {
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

    const lama = Math.min(4, s.inhaleElapsed);
    const tebal = clamp((lama - 1) / 3, 0, 1);

    // publikasikan state (dibatasi via perbandingan sederhana)
    setPub((prev) => {
      const next: PuffState = {
        phase: s.phase,
        count: s.count,
        d,
        buka,
        lama,
        tebal,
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
        prev.buka === next.buka &&
        prev.lama === next.lama &&
        prev.tebal === next.tebal
      ) {
        return prev;
      }
      return next;
    });

    return {
      phase: s.phase,
      showCigarette,
      emberGlow,
      emberPulse,
      exhaleCmd,
      stopCmd,
    };
  }, []);

  // reset saat mount
  useEffect(() => {
    reset();
  }, [reset]);

  return { pub, update, reset };
}
