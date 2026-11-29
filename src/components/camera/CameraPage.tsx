import { lazy, Suspense, useEffect, useCallback, useRef, useState } from 'react';
import { useCamera } from '../../hooks/useCamera';
import { useHandDetection } from '../../hooks/useHandDetection';
import { useASLClassifier } from '../../hooks/useASLClassifier';
import { useSoundEffects } from '../../hooks/useSoundEffects';
import { PredictionBuffer } from '../../utils/predictionBuffer';
import { announceToScreenReader } from '../../utils/accessibility';
import { CameraView } from './CameraView';
import { PredictionDisplay } from './PredictionDisplay';
import { CameraControls } from './CameraControls';
import { share } from '../../utils/share';
import { showToast } from '../../utils/toast';
import { HandGuide } from './HandGuide';
import { CameraTutorial } from './CameraTutorial';
import './CameraPage.css';
import './PhraseMode.css';
import { modeFromSearch, type CameraMode } from '../../utils/cameraMode';

// Pulls in ONNX Runtime and three more MediaPipe models — only on demand
const PhraseMode = lazy(() => import('./PhraseMode'));

interface CameraPageProps {
  onBack?: () => void;
}

type CameraState = 'loading' | 'permission' | 'active' | 'error';

// Target frame rate for hand detection (lower = less CPU usage)
const TARGET_FPS = 15;
const FRAME_INTERVAL = 1000 / TARGET_FPS;

// The second mode recognizes individual signs from a 250-sign vocabulary (one or
// several in a row). It is called "Signs", not "Phrases": the model was trained
// and measured on single signs and is not validated on real phrases. Its internal
// id stays 'phrases' (PhraseMode, the sign-phrases model folder)
const MODES: { id: CameraMode; label: string; beta?: boolean }[] = [
  { id: 'letters', label: 'Letters' },
  { id: 'phrases', label: 'Signs', beta: true },
];


export default function CameraPage({ onBack }: CameraPageProps) {
  const handleBack = onBack ?? (() => { window.location.href = '/'; });
  const [mode, setMode] = useState<CameraMode>(() => modeFromSearch(window.location.search));

  return (
    <>
      <div className="camera-mode-switch">
        <div className="camera-mode-switch__group" role="group" aria-label="Recognition mode">
          {MODES.map(m => (
            <button
              key={m.id}
              className={`camera-mode-switch__tab ${mode === m.id ? 'camera-mode-switch__tab--active' : ''}`}
              aria-pressed={mode === m.id}
              onClick={() => setMode(m.id)}
            >
              {m.label}
              {m.beta && <span className="camera-mode-switch__beta">Beta</span>}
            </button>
          ))}
        </div>
      </div>

      {mode === 'letters' ? (
        <SpellingMode onBack={handleBack} />
      ) : (
        <Suspense fallback={<div className="camera-page"><div className="camera-page__loading"><div className="camera-page__spinner" /></div></div>}>
          <PhraseMode onBack={handleBack} />
        </Suspense>
      )}
    </>
  );
}

function SpellingMode({ onBack: handleBack }: { onBack: () => void }) {
  const { videoRef, isReady: cameraReady, isLoading: cameraLoading, error: cameraError, facingMode, flipCamera, startCamera, stopCamera } = useCamera();
  const { landmarks, normalizedLandmarks, isHandDetected, isLoading: handLoading, error: handError, processFrame } = useHandDetection();
  const { predict, isLoading: modelLoading, error: modelError } = useASLClassifier();
  const { isEnabled: soundEnabled, toggleSounds, playLetterAdded } = useSoundEffects();

  const [prediction, setPrediction] = useState<string | null>(null);
  const [confidence, setConfidence] = useState<number>(0);
  const [spelledLetters, setSpelledLetters] = useState<string[]>([]);
  const [holdProgress, setHoldProgress] = useState<number>(0);
  const [signsRecognized, setSignsRecognized] = useState(0);
  // Mean confidence of the signs added this session (the live value drops to 0 between signs)
  const [avgConfidence, setAvgConfidence] = useState<number | null>(null);
  const confidenceTotalRef = useRef({ sum: 0, count: 0 });
  const [tutorialComplete, setTutorialComplete] = useState(false);

  const predictionBufferRef = useRef(new PredictionBuffer(5, 0.6));
  const lastAddedLetterRef = useRef<string | null>(null);
  const lastStablePredictionRef = useRef<string | null>(null);
  const letterHoldStartRef = useRef<number | null>(null);
  const LETTER_HOLD_THRESHOLD = 1000; // ms
  const animationFrameRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const isMountedRef = useRef(true);

  const isLoading = handLoading || modelLoading;
  const error = cameraError || handError || modelError;

  const state: CameraState = (() => {
    if (isLoading) return 'loading';
    if (error) return 'error';
    if (!cameraReady) return 'permission';
    return 'active';
  })();

  useEffect(() => {
    // Not keyed on cameraError: "Try Again" calls startCamera, which clears it,
    // and this effect would then open a second camera request alongside
    if (!isLoading && !handError && !modelError) {
      startCamera();
    }
  }, [isLoading, handError, modelError, startCamera]);

  // Read through a ref so a new sound callback (sounds toggled) doesn't re-run
  // recognition on a frame that has already been classified
  const playLetterAddedRef = useRef(playLetterAdded);
  useEffect(() => { playLetterAddedRef.current = playLetterAdded; }, [playLetterAdded]);

  useEffect(() => {
    // The first detection compiles GPU shaders and blocks the main thread for
    // seconds; wait for the tutorial to close so its buttons stay responsive
    if (!cameraReady || isLoading || !tutorialComplete) return;

    const processLoop = (timestamp: number) => {
      if (!isMountedRef.current) return;

      const elapsed = timestamp - lastFrameTimeRef.current;
      if (elapsed >= FRAME_INTERVAL) {
        lastFrameTimeRef.current = timestamp;

        const video = videoRef.current;
        if (video) {
          processFrame(video);
        }
      }

      animationFrameRef.current = requestAnimationFrame(processLoop);
    };

    animationFrameRef.current = requestAnimationFrame(processLoop);

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [cameraReady, isLoading, tutorialComplete, videoRef, processFrame]);

  useEffect(() => {
    if (landmarks && !isLoading) {
      let isCurrent = true;
      void predict(landmarks).then(result => {
        if (!isCurrent || !result) return;
        predictionBufferRef.current.add(result.label, result.confidence);
        const stable = predictionBufferRef.current.getStable();
        if (stable) {
          // Confidence of the frames that agree on this label, not of the latest
          // frame, which may have predicted something else
          const { label: stablePrediction, confidence: stableConfidence } = stable;
          setPrediction(stablePrediction);
          setConfidence(stableConfidence);

          const now = Date.now();

          if (stablePrediction !== lastStablePredictionRef.current) {
            lastStablePredictionRef.current = stablePrediction;
            letterHoldStartRef.current = null;
          }

          if (stablePrediction === lastAddedLetterRef.current || stableConfidence <= 0.8) {
            // Already added, or a low-confidence frame: the hold must restart from scratch
            letterHoldStartRef.current = null;
            setHoldProgress(0);
          } else {
            // Measure one continuous high-confidence interval for this label
            if (letterHoldStartRef.current === null) letterHoldStartRef.current = now;
            const elapsed = now - letterHoldStartRef.current;
            setHoldProgress(Math.min(elapsed / LETTER_HOLD_THRESHOLD, 1));

            if (elapsed >= LETTER_HOLD_THRESHOLD) {
              setSpelledLetters(prev => [...prev, stablePrediction]);
              setSignsRecognized(prev => prev + 1);
              const totals = confidenceTotalRef.current;
              totals.sum += stableConfidence;
              totals.count += 1;
              setAvgConfidence(totals.sum / totals.count);
              lastAddedLetterRef.current = stablePrediction;
              letterHoldStartRef.current = null;
              setHoldProgress(0);
              announceToScreenReader(`Added ${stablePrediction.toUpperCase()} to spelling`);
              playLetterAddedRef.current();
            }
          }
        } else {
          lastStablePredictionRef.current = null;
          letterHoldStartRef.current = null;
          setHoldProgress(0);
        }
      });
      return () => { isCurrent = false; };
    }
    // Once per new set of landmarks (each detected frame), never again for the same one
  }, [landmarks, isLoading, predict]);

  useEffect(() => {
    if (!isHandDetected) {
      predictionBufferRef.current.clear();
      lastStablePredictionRef.current = null;
      letterHoldStartRef.current = null;
      lastAddedLetterRef.current = null;
      queueMicrotask(() => {
        setPrediction(null);
        setConfidence(0);
        setHoldProgress(0);
      });
    }
  }, [isHandDetected]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (state === 'loading') {
      announceToScreenReader('Loading hand detection models, please wait');
    } else if (state === 'error') {
      announceToScreenReader(`Camera error: ${error}`, 'assertive');
    } else if (state === 'active') {
      announceToScreenReader('Camera ready. Show your hand to start signing');
    }
  }, [state, error]);

  const handleRetry = useCallback(() => {
    // If hand/model detection failed, the singleton promise was reset — need a full reload to retry.
    if (handError || modelError) {
      window.location.reload();
      return;
    }
    startCamera();
  }, [handError, modelError, startCamera]);

  const handleClearSpelling = useCallback(() => {
    setSpelledLetters([]);
    lastAddedLetterRef.current = null;
  }, []);

  const handleBackspace = useCallback(() => {
    setSpelledLetters(prev => prev.slice(0, -1));
    lastAddedLetterRef.current = null;
  }, []);

  // Between words; also lets the next word start with the letter just signed
  const handleSpace = useCallback(() => {
    setSpelledLetters(prev => (prev.length === 0 || prev[prev.length - 1] === ' ' ? prev : [...prev, ' ']));
    lastAddedLetterRef.current = null;
  }, []);

  const spelledText = spelledLetters.join('').trim().toUpperCase();

  const handleCopy = useCallback(async () => {
    if (!spelledText) return;
    const copied = await share.copyToClipboard(spelledText);
    showToast(copied ? `Copied "${spelledText}"` : "Couldn't copy to the clipboard", copied ? 'success' : 'error');
  }, [spelledText]);

  const handleSpeak = useCallback(() => {
    if (!spelledText || !('speechSynthesis' in window)) return;
    const utterance = new SpeechSynthesisUtterance(spelledText);
    utterance.rate = 0.8;
    speechSynthesis.speak(utterance);
  }, [spelledText]);

  // Confidence percentage label for display
  const confidencePct = Math.round(confidence * 100);

  return (
    <div className="camera-page">
      {state === 'loading' && (
        <div className="camera-page__loading">
          <div className="camera-page__spinner" />
          <p>Preparing camera recognition...</p>
          <div className="camera-page__loading-steps">
            <div className={`camera-page__loading-step ${!handLoading ? 'camera-page__loading-step--done' : 'camera-page__loading-step--active'}`}>
              <span className="camera-page__step-icon">
                {!handLoading ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <div className="camera-page__step-spinner" />
                )}
              </span>
              <span>Hand detection model</span>
            </div>
            <div className={`camera-page__loading-step ${!modelLoading ? 'camera-page__loading-step--done' : handLoading ? '' : 'camera-page__loading-step--active'}`}>
              <span className="camera-page__step-icon">
                {!modelLoading ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : handLoading ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.4">
                    <circle cx="12" cy="12" r="10" />
                  </svg>
                ) : (
                  <div className="camera-page__step-spinner" />
                )}
              </span>
              <span>ASL classifier model</span>
            </div>
          </div>
        </div>
      )}

      {state === 'error' && (
        <div className="camera-page__error">
          <div className="camera-page__error-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
          <h2>Camera Error</h2>
          <p>{error}</p>
          <div className="camera-page__error-actions">
            <button onClick={handleRetry} className="camera-page__button camera-page__button--primary">
              Try Again
            </button>
            <button onClick={handleBack} className="camera-page__button">
              Go Back
            </button>
          </div>
        </div>
      )}

      {/* Two-panel layout when camera is active/permission */}
      {(state === 'permission' || state === 'active') && (
        <>
          {/* LEFT: dark camera panel */}
          <div className="camera-page__left">
            <div className="camera-page__stage">
              <CameraView
                videoRef={videoRef}
                isLoading={cameraLoading}
                facingMode={facingMode}
                landmarks={normalizedLandmarks}
              />

              {!isHandDetected && spelledLetters.length === 0 && (
                <HandGuide
                  isHandDetected={isHandDetected}
                  showGuide={true}
                />
              )}

              {(isHandDetected || spelledLetters.length > 0) && (
                <PredictionDisplay
                  prediction={prediction}
                  confidence={confidence}
                  isHandDetected={isHandDetected}
                  holdProgress={holdProgress}
                />
              )}

              <div className="camera-page__device-badge">
                <span aria-hidden="true" />
                On-device
              </div>

              <CameraControls
                onBack={handleBack}
                onFlipCamera={flipCamera}
                facingMode={facingMode}
                soundEnabled={soundEnabled}
                onToggleSound={toggleSounds}
              />
            </div>
            <div className="camera-page__camera-footer" aria-hidden="true" />
          </div>

          {/* RIGHT: info panel */}
          <div className="camera-page__right">
            <div className="camera-page__right-top">
              <div className="camera-page__your-turn">YOUR TURN</div>

              {prediction ? (
                <>
                  <h2 className="camera-page__spell-heading">
                    Reading: <strong>{prediction.toUpperCase()}</strong>
                    {confidence > 0 && (
                      <span style={{ fontSize: '0.875rem', fontWeight: 400, color: 'var(--md-sys-color-on-surface-variant)', marginLeft: 8 }}>
                        {confidencePct}% confident
                      </span>
                    )}
                  </h2>
                  <p className="camera-page__instruction">
                    Hold the sign steady for 1 second to add it to your spelling.
                  </p>
                </>
              ) : (
                <>
                  <h2 className="camera-page__spell-heading">
                    {spelledLetters.length > 0
                      ? `Spelled: "${spelledLetters.join('').toUpperCase()}"`
                      : 'Show your hand'}
                  </h2>
                  <p className="camera-page__instruction">
                    Position your hand in front of the camera. Sign letters to spell words.
                  </p>
                </>
              )}

              {/* Spelled letters as boxes */}
              {spelledLetters.length > 0 && (
                <div className="camera-page__letter-boxes" aria-label="Spelled letters">
                  {spelledLetters.map((letter, i) => (
                    letter === ' '
                      ? <div key={i} className="camera-page__letter-space" aria-label="space" />
                      : (
                        <div key={i} className="camera-page__letter-box camera-page__letter-box--filled">
                          {letter.toUpperCase()}
                        </div>
                      )
                  ))}
                </div>
              )}

              {spelledLetters.length > 0 && (
                <div className="camera-page__right-actions">
                  <button className="camera-page__hint-btn" onClick={handleSpace}>
                    Space
                  </button>
                  <button className="camera-page__hint-btn" onClick={handleBackspace}>
                    ← Backspace
                  </button>
                  <button className="camera-page__hint-btn" onClick={handleCopy}>
                    Copy
                  </button>
                  {'speechSynthesis' in window && (
                    <button className="camera-page__hint-btn" onClick={handleSpeak}>
                      Speak
                    </button>
                  )}
                  <button className="camera-page__skip-btn" onClick={handleClearSpelling}>
                    Clear all
                  </button>
                </div>
              )}
            </div>

            {/* Stats section */}
            <div className="camera-page__stats-section">
              <div className="camera-page__stats-label">THIS SESSION</div>
              <div className="camera-page__stats-grid">
                <div className="camera-page__stat-item">
                  <span className="camera-page__stat-val">{signsRecognized}</span>
                  <span className="camera-page__stat-lbl">Signs read</span>
                </div>
                <div className="camera-page__stat-item">
                  <span className="camera-page__stat-val">{spelledLetters.filter(l => l !== ' ').length}</span>
                  <span className="camera-page__stat-lbl">Letters spelled</span>
                </div>
                <div className="camera-page__stat-item">
                  <span className="camera-page__stat-val">
                    {avgConfidence !== null ? `${Math.round(avgConfidence * 100)}%` : '—'}
                  </span>
                  <span className="camera-page__stat-lbl">Avg confidence</span>
                </div>
              </div>
            </div>

            {/* Privacy notice */}
            <div className="camera-page__privacy">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              Private by design — no video is stored or sent to any server.
            </div>
          </div>
        </>
      )}

      {!tutorialComplete && (
        <CameraTutorial onComplete={() => setTutorialComplete(true)} />
      )}
    </div>
  );
}
