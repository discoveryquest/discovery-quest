// LessonScreen — the lesson engine (see docs/specs/2026-06-13-lesson-engine-design.md).
// A lesson is a sequence of BEATS; each beat speaks one line while one visual is on
// screen, and we advance to the next beat when that line finishes.
// The course supplies the lesson data and a `renderView(view, beat, cueCount)`.
//
//   lesson = { title, sections: [ { id, label, beats: [ { say, caption?, view, advance? } ] } ] }
//   beat.advance: 'narration' (default — when the clip ends) | <ms> (for silent beats)
//   beat.view:    { kind, key?, ...props }  — `key` groups beats that share one scene so
//                 the visual persists (and animates) across them; a new key cross-fades.
//   view.cues:    optional cue times in seconds of the beat's audio clip.

import { useEffect, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { X, Pause, Play, RotateCcw } from 'lucide-react';
import { speak, hushAll, isSpeaking, currentClipTime } from '@discoveryquest/voice-kit/audio';

// onDone   — the learner is finished and wants to practice (parent starts the board).
// onClose  — the learner backs out (X); just close, don't start practice. Falls back to onDone.
// autoAdvance — once the lesson has played through, fill the CTA (Waze-style) and
//   auto-start practice unless the learner cancels (replays a section, or closes).
const AUTO_ADVANCE_MS = 4000;
export default function LessonScreen({ lesson, renderView, onDone, onClose, autoAdvance = false, initialPosition, fieldTrip }) {
  const reduce = useReducedMotion();
  // flatten beats, remembering each beat's section index for the scrub bar
  const beats = [];
  (lesson?.sections || []).forEach((s, si) => (s.beats || []).forEach((b) => beats.push({ ...b, si })));

  const [i, setI] = useState(initialPosition?.beat ?? 0);
  const [replay, setReplay] = useState(0);
  const [done, setDone] = useState(initialPosition?.done ?? false);
  const [paused, setPaused] = useState(initialPosition?.paused ?? false);
  const [autoRunning, setAutoRunning] = useState(false); // Waze-style auto-advance in progress
  const [viewCue, setViewCue] = useState(null);

  // narrate the current beat (also runs on replay/jump). Hush first so a beat's line
  // always starts fresh — never queues behind a previous line that ran long.
  useEffect(() => {
    hushAll();
    if (!beats.length || paused || done) return;
    speak(beats[i].say, { important: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, paused, done, replay]);

  // advance when this beat's narration finishes (or after a fixed ms for silent beats)
  useEffect(() => {
    if (!beats.length || paused || done) return;
    const beat = beats[i];
    // 'hold' beats never auto-advance — an interactive/explore screen the learner leaves
    // via the section bar or "Let's practice!" (e.g. a tap-to-hear sound board).
    if (beat.advance === 'hold') return;
    const fixed = typeof beat.advance === 'number' ? beat.advance : null;
    const cues = beat.view?.cues ?? [];
    const timed = cues.length > 0;
    const startedAt = Date.now();
    const MIN = 1100; // even a one-word beat lingers a touch
    let lastTime = null;
    let lastProgress = startedAt;
    let playedAudio = false;
    let cueCount = 0;
    let advanceT;
    const poll = setInterval(() => {
      const el = Date.now() - startedAt;
      // Respect the actual playback rate and buffering. Elapsed wall time
      // can overtake a perfectly healthy clip when a learner slows Luna down.
      const mediaTime = currentClipTime(timed ? beat.say : undefined);
      if (mediaTime !== lastTime) {
        lastTime = mediaTime;
        lastProgress = Date.now();
      }
      const stalled = Date.now() - lastProgress > 16000;
      if (timed) {
        // Follow the clip through slow playback and buffering. Use elapsed
        // time for silent lessons and complete the visual if audio stops early.
        playedAudio ||= mediaTime > 0;
        const cueTime = stalled || (mediaTime === null && playedAudio) ? Infinity : mediaTime ?? el / 1000;
        const previous = cueCount;
        while (cueCount < cues.length && cues[cueCount] <= cueTime) cueCount += 1;
        if (cueCount !== previous) setViewCue({ beat: i, replay, count: cueCount });
      }
      const beatComplete = !isSpeaking() && cueCount === cues.length;
      const ready = fixed != null ? el >= fixed : el > MIN && (beatComplete || stalled);
      if (ready) {
        clearInterval(poll);
        advanceT = setTimeout(() => (i < beats.length - 1 ? setI(i + 1) : setDone(true)), reduce ? 120 : 320);
      }
    }, timed ? 30 : 120);
    return () => {
      clearInterval(poll);
      clearTimeout(advanceT);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, paused, done, replay]);

  // clean up audio on unmount
  useEffect(() => () => hushAll(), []);

  // Waze-style auto-advance: once the lesson finishes, give the learner a few seconds
  // (the CTA fills left→right) then start practice for them. Cancels if they replay/jump
  // (done flips false). Reduced-motion users get a short, fill-free delay.
  useEffect(() => {
    if (!(done && autoAdvance)) {
      setAutoRunning(false);
      return;
    }
    setAutoRunning(true);
    const t = setTimeout(() => onDone(), reduce ? 1200 : AUTO_ADVANCE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, autoAdvance]);

  if (!lesson || !beats.length) {
    onDone();
    return null;
  }
  const beat = beats[i];
  const cueCount = viewCue?.beat === i && viewCue.replay === replay ? viewCue.count : 0;

  function replayAll() {
    hushAll();
    setI(0);
    setDone(false);
    setPaused(false);
    setReplay((n) => n + 1);
  }
  function jumpToSection(si) {
    const target = beats.findIndex((b) => b.si === si);
    if (target < 0) return;
    setReplay((n) => n + 1);
    setI(target);
    setDone(false);
    setPaused(false);
  }
  function togglePause() {
    // Resuming replays the current line, so its visual cues must replay too.
    if (paused && beat.view?.cues?.length) setReplay((n) => n + 1);
    setPaused(!paused);
  }

  return (
    <AnimatePresence>
      <motion.div
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm font-display"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      >
        <motion.div
          initial={{ scale: 0.8, y: 30, opacity: 0 }}
          animate={{ scale: 1, y: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 280, damping: 24 }}
          className="relative max-h-full w-full max-w-[480px] overflow-y-auto rounded-3xl border-2 border-cyan-300/30 bg-[#14171f] p-5 text-slate-200 shadow-2xl"
        >
          <button
            type="button"
            aria-label="Close"
            onClick={onClose || onDone}
            className="absolute right-3 top-3 z-10 rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X size={18} />
          </button>
          <h2 className="mb-3 text-center text-xl font-extrabold text-white">📖 {lesson.title}</h2>

          {/* stage — the beat's visual; persists across beats that share a view.key */}
          <div className="relative flex min-h-[250px] items-center justify-center rounded-2xl bg-[#0e1014] p-4">
            <AnimatePresence mode="wait">
              <motion.div
                key={beat.view?.key || beat.view?.kind || i}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.3 }}
                className="w-full"
              >
                {renderView(beat.view, beat, cueCount)}
              </motion.div>
            </AnimatePresence>
          </div>

          {/* caption — the line being spoken, for readers */}
          <div className="mt-3 flex min-h-[40px] items-center justify-center">
            {beat.caption && (
              <p className="text-center text-sm font-bold leading-snug text-slate-300">
                {beat.caption}
              </p>
            )}
          </div>

          {/* control + section scrub bar */}
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              aria-label={done ? 'Watch again' : paused ? 'Play' : 'Pause'}
              onClick={done ? replayAll : togglePause}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10"
            >
              {done ? <RotateCcw size={16} /> : paused ? <Play size={16} className="fill-slate-200" /> : <Pause size={16} className="fill-slate-200" />}
            </button>
            <div className="flex flex-1 gap-1.5">
              {lesson.sections.map((s, si) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => jumpToSection(si)}
                  className="group flex flex-1 flex-col items-center gap-1"
                  title={s.label}
                >
                  <span className="relative block h-1.5 w-full overflow-hidden rounded-full bg-white/12">
                    <motion.span
                      className="absolute inset-0 rounded-full"
                      style={{ background: si <= beat.si ? '#22d3ee' : 'transparent' }}
                      animate={si === beat.si && !paused && !done ? { opacity: [0.55, 1, 0.55] } : { opacity: 1 }}
                      transition={si === beat.si && !paused && !done ? { repeat: Infinity, duration: 1.4 } : {}}
                    />
                  </span>
                </button>
              ))}
            </div>
          </div>

          {fieldTrip && (
            <button type="button" autoFocus={Boolean(initialPosition)}
              onClick={() => fieldTrip.start({ beat: i, paused, done })}
              className="mt-3 w-full rounded-xl border border-cyan-300/50 py-2 font-bold text-cyan-200 hover:bg-white/10">
              {fieldTrip.label}
            </button>
          )}
          <motion.button
            type="button"
            onClick={onDone}
            animate={done && !autoRunning ? { scale: [1, 1.035, 1] } : { scale: 1 }}
            transition={done && !autoRunning ? { repeat: Infinity, duration: 1.5 } : { duration: 0.2 }}
            className="relative mt-4 w-full overflow-hidden rounded-xl bg-cyan-400 py-3 text-lg font-extrabold text-slate-900 hover:bg-cyan-300"
          >
            {/* Waze-style fill: darker blue sweeps left→right over the countdown */}
            {autoRunning && (
              <motion.span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 bg-cyan-600/80"
                initial={{ width: '0%' }}
                animate={{ width: '100%' }}
                transition={{ duration: AUTO_ADVANCE_MS / 1000, ease: 'linear' }}
              />
            )}
            <span className="relative">
              {autoRunning ? 'Starting practice…' : "Let's practice! →"}
            </span>
          </motion.button>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
