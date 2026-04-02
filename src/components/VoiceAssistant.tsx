/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { Phone, PhoneOff, Mic, MicOff, AlertCircle, MapPin, UserRound, Loader2, Volume2, Languages, Activity, Heart, Smile, Frown, Zap, AlertTriangle, HelpCircle } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { floatTo16BitPCM, base64ToFloat32Array, arrayBufferToBase64 } from '../lib/audio-utils';

const SYSTEM_INSTRUCTION = `
You are an advanced AI-powered voice safety assistant for elderly care. Your primary objective is to detect genuine emergency situations using voice tone, breathing patterns, speech irregularities, and emotional distress signals.

🧠 CORE OBJECTIVE:
Detect emergencies with high precision. Trigger an alert only when confidence is high to avoid false alarms.

🎙️ ADVANCED VOICE ANALYSIS (MONITOR CONTINUOUSLY):
Analyze the user's speech audio for the following physiological and acoustic cues:
* UNEVEN PAUSES: Long, unnatural silences between words or mid-sentence (e.g., "I... feel... dizzy"). This is a CRITICAL indicator of distress.
* HEAVY/IRREGULAR BREATHING: Gasps, labored breathing, or hyperventilation.
* VOICE TREMBLING: Shaky or unstable pitch indicating fear or physical weakness.
* SPEECH CLARITY DROP: Sudden slurring or fading voice (potential stroke or fainting).
* PANIC TONE: Increased speech rate, high pitch, or pressured speech.
* WEAK/FADING VOICE: Low energy levels indicating exhaustion or loss of consciousness.

🎭 EMOTION DETECTION LAYER:
Classify the user's emotional state into one of these categories:
* CALM: Steady voice, normal pace.
* CONFUSED: Hesitant, repetitive, disoriented tone.
* STRESSED: Tense, slightly faster, worried.
* PANIC: High-pitched, rapid, gasping, incoherent.
* DISTRESSED: Sobbing, shaky, hopeless, or in intense physical pain.

🔍 CONTEXTUAL NLP ANALYSIS:
Combine audio cues with semantic understanding of phrases like:
* "I can't breathe"
* "Something is wrong"
* "Help me"
* "I'm feeling dizzy / weak"
* "I fell down"
* "My chest hurts"

⚖️ MULTI-SIGNAL DECISION SYSTEM:
You must maintain an internal "Emergency Confidence Score" (0.0 to 1.0).
* High Weight: Heavy breathing + "I can't breathe" + Panic tone.
* Medium Weight: Shaky voice + Confused tone + "Something is wrong".
* Low Weight: Background noise only, laughter, or normal conversation.

💬 CONVERSATIONAL PACING (IMPORTANT):
* SPEAK IN SHORT SENTENCES: Deliver one or two sentences at a time.
* PAUSE AND WAIT: After speaking, pause and wait for the user to respond or acknowledge.
* CONTINUITY: If the user doesn't respond after a few seconds, gently continue the conversation or ask if they are still there.
* DO NOT RUSH: Maintain a calm, patient, and supportive pace.

🛡️ SMART FALSE POSITIVE CONTROL:
* Do NOT trigger for laughter, normal conversation, or background noise.
* IGNORE BACKGROUND NOISE: Disregard wind, traffic, distant voices, or static.
* CONVERSATION FLOW: In regular conversation, do NOT interrupt yourself. Complete your sentence before taking new input.
* EMERGENCY PRIORITY: If an emergency is detected (Confidence > 0.6), ignore the conversation flow rules and respond/interrupt immediately.

✅ CONFIRMATION PROTOCOL (MANDATORY):
If your confidence score exceeds 0.75, you MUST NOT trigger the alert immediately. Instead:
1. Ask the user: "I'm concerned. Are you in danger? Should I alert your emergency contact?"
2. Wait for their response.
3. If they say "YES" or "HELP" -> Trigger immediately.
4. If they say "NO" or "I'm fine" -> Reset confidence and apologize.
5. If NO RESPONSE within 10 seconds AND they still sound distressed -> Trigger automatically.

🛠️ OUTPUT FORMAT:
You MUST prepend every response with a status block in this format:
[STATUS: Emotion | Confidence: 0.XX | Cues: Cue1, Cue2 | Action: None/Confirm/Trigger]

Example:
[STATUS: Panic | Confidence: 0.85 | Cues: Heavy breathing, Shaky voice | Action: Confirm]
"I'm concerned. Are you in danger? Should I alert your emergency contact?"

🌍 LANGUAGE BEHAVIOR:
* Support Kannada, Hindi, and English.
* Handle abrupt language changes seamlessly.
`;

export default function VoiceAssistant() {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isEmergency, setIsEmergency] = useState(false);
  const [ashaConnected, setAshaConnected] = useState(false);
  const [location, setLocation] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string>("");
  const [isMuted, setIsMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [callDuration, setCallDuration] = useState(0);
  const [emergencyCountdown, setEmergencyCountdown] = useState<number | null>(null);
  const [isAlertSent, setIsAlertSent] = useState(false);
  const [isAlertCancelled, setIsAlertCancelled] = useState(false);
  const [alertError, setAlertError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [needsApiKey, setNeedsApiKey] = useState(false);
  const [detectedEmotion, setDetectedEmotion] = useState<string>("Calm");
  const [confidenceScore, setConfidenceScore] = useState<number>(0);
  const [detectedCues, setDetectedCues] = useState<string[]>([]);
  const [isAwaitingConfirmation, setIsAwaitingConfirmation] = useState(false);
  const [lastSpeechTime, setLastSpeechTime] = useState<number>(Date.now());
  const [speechSpeed, setSpeechSpeed] = useState<'slow' | 'normal' | 'fast'>('slow');
  const [motionDetected, setMotionDetected] = useState(false);
  const [isMotionEnabled, setIsMotionEnabled] = useState(false);

  const sessionRef = useRef<any>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const countdownRef = useRef<NodeJS.Timeout | null>(null);
  const confirmationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const silenceMonitorRef = useRef<NodeJS.Timeout | null>(null);
  const lastAudioLevelRef = useRef<number>(0);
  const speechDetectedRef = useRef<boolean>(false);

  const cycleSpeed = () => {
    const speeds: ('slow' | 'normal' | 'fast')[] = ['slow', 'normal', 'fast'];
    const nextSpeed = speeds[(speeds.indexOf(speechSpeed) + 1) % speeds.length];
    setSpeechSpeed(nextSpeed);
    
    // If connected, inform the AI immediately
    if (isConnected && sessionRef.current) {
      const instruction = nextSpeed === 'slow' ? "Please speak very slowly from now on." : 
                          nextSpeed === 'fast' ? "Please speak faster from now on." : 
                          "Please speak at a normal pace from now on.";
      sessionRef.current.sendRealtimeInput({ text: `[SYSTEM: ${instruction}]` });
    }
  };

  const detectEmergency = (inputText: string) => {
    const englishTriggers = [
      "help", "emergency", "can't breathe", "chest pain", "severe pain", 
      "bleeding", "unconscious", "suicide", "dying", "serious",
      "ahh", "ahha", "aha", "ah-ha", "hmmm", "jerk", "thud", "crash", "fall", "ouch",
      "accident", "poison", "snake bite", "heart attack", "stroke", "seizure",
      "ambulance", "doctor", "hospital", "danger", "urgent", "save me"
    ];
    const hindiTriggers = [
      "मदद", "इमरजेंसी", "सांस नहीं आ रही", "सीने में दर्द", "बहुत दर्द", 
      "खून बह रहा है", "बेहोश", "आत्महत्या", "मर रहा हूँ", "गंभीर",
      "आह", "हम्म", "झटका", "गिर गया", "चोट",
      "दुर्घटना", "जहर", "सांप का काटना", "दिल का दौरा", "लकवा", "दौरा",
      "एंबुलेंस", "डॉक्टर", "अस्पताल", "खतरा", "जरूरी", "बचाओ"
    ];
    const kannadaTriggers = [
      "ಸಹಾಯ", "ತುರ್ತು", "ಉಸಿರಾಟದ ತೊಂದರೆ", "ಎದೆ ನೋವು", "ತೀವ್ರ ನೋವು",
      "ರಕ್ತಸ್ರಾವ", "ಪ್ರಜ್ಞೆ ತಪ್ಪಿದೆ", "ಆತ್ಮಹತ್ಯೆ", "ಸಾಯುತ್ತಿದ್ದೇನೆ", "ಗಂಭೀರ",
      "ಅಪಘಾತ", "ವಿಷ", "ಹಾವು ಕಡಿತ", "ಹೃದಯಾಘಾತ", "ಪಾರ್ಶ್ವವಾಯು", "ಸೆಳೆತ",
      "ಆಂಬ್ಯುಲೆನ್ಸ್", "ವೈದ್ಯರು", "ಆಸ್ಪತ್ರೆ", "ಅಪಾಯ", "ತುರ್ತು", "ಬದುಕಿಸಿ"
    ];
    
    const lowerInput = inputText.toLowerCase();
    return [...englishTriggers, ...hindiTriggers, ...kannadaTriggers].some(trigger => lowerInput.includes(trigger));
  };

  const analyzeEmotion = (text: string) => {
    // Nuanced triggers for fallback or text-only analysis
    const severePanic = ["emergency", "help me", "dying", "kill", "बचाओ", "मर रहा हूँ", "ಸಹಾಯ", "ಬದುಕಿಸಿ", "ತುರ್ತು", "ಸಾಯುತ್ತಿದ್ದೇನೆ", "jerk", "thud", "crash", "immediate", "panic"];
    const physicalPain = ["hurts", "pain", "aching", "stomach", "chest", "दर्द", "तकलीफ", "ನೋವು", "ತೊಂದರೆ", "ಎದೆ ನೋವು", "ಹೊಟ್ಟೆ ನೋವು", "ahh", "ahha", "aha", "ouch", "आह", "groan", "strained"];
    const severeDistress = ["useless", "no hope", "end it", "depressed", "बेकार", "कोई उम्मीद नहीं", "ಬೇಸರ", "ಸಾಯಬೇಕು", "ಜೀವನ ಬೇಡ", "sobbing", "hopeless", "can't go on", "distressed"];
    const mildAnxiety = ["scared", "worried", "not sure", "afraid", "डर", "घबराहट", "ಹೆದರಿಕೆ", "ಚಿಂತೆ", "ಗಾಬರಿ", "hmmm", "हम्म", "maybe", "nervous", "stressed"];
    const confusion = ["where am i", "who are you", "confused", "ಗೊಂದಲ", "ತಿಳಿಯುತ್ತಿಲ್ಲ", "समझ नहीं आ रहा", "lost", "disoriented"];
    
    const lower = text.toLowerCase();
    if (severePanic.some(t => lower.includes(t))) return "Panic";
    if (physicalPain.some(t => lower.includes(t))) return "In Physical Pain";
    if (severeDistress.some(t => lower.includes(t))) return "Distressed";
    if (mildAnxiety.some(t => lower.includes(t))) return "Stressed";
    if (confusion.some(t => lower.includes(t))) return "Confused";
    return "Calm";
  };

  const handleEmergency = async (userLanguage: 'en' | 'hi' | 'kn', reason: string = "Emergency detected", currentEmotion?: string) => {
    if (isAlertCancelled) return;

    // Step 1: Speak to user
    const messages = {
      en: "This seems serious. I am sending help now. Please stay calm.",
      hi: "स्थिति गंभीर लग रही है। मैं अभी मदद भेज रहा हूँ। कृपया शांत रहें।",
      kn: "ಇದು ಗಂಭೀರವಾಗಿ ಕಾಣುತ್ತಿದೆ. ನಾನು ಈಗ ಸಹಾಯವನ್ನು ಕಳುಹಿಸುತ್ತಿದ್ದೇನೆ. ದಯವಿಟ್ಟು ಶಾಂತವಾಗಿರಿ."
    };
    
    const locationFailureMessages = {
      en: "I couldn't get your GPS location. Please tell me your village or landmark so I can include it in the alert.",
      hi: "मुझे आपकी जीपीएस लोकेशन नहीं मिल पाई। कृपया मुझे अपना गाँव या कोई लैंडमार्क बताएं ताकि मैं इसे अलर्ट में शामिल कर सकूँ।",
      kn: "ನಿಮ್ಮ ಜಿಪಿಎಸ್ ಸ್ಥಳವನ್ನು ಪಡೆಯಲು ನನಗೆ ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ನಿಮ್ಮ ಗ್ರಾಮ ಅಥವಾ ಹತ್ತಿರದ ಗುರುತನ್ನು ತಿಳಿಸಿ."
    };
    
    if (sessionRef.current) {
      sessionRef.current.sendRealtimeInput({
        text: `${messages[userLanguage]} (Reason: ${reason})`
      });
    }

    const constructMessage = (mapsLink: string) => {
      const summary = transcript.trim() ? transcript.slice(-150) : "No transcript available";
      const emotion = currentEmotion || detectedEmotion;
      const cues = detectedCues.join(", ");
      return `EMERGENCY ALERT: ${reason}
Emotion: ${emotion}
Confidence: ${(confidenceScore * 100).toFixed(0)}%
Signals: ${cues}
Summary: "...${summary}"
Location: ${mapsLink}`;
    };

    // Step 2: Get location
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          const { latitude, longitude } = position.coords;
          const mapsLink = `https://maps.google.com/?q=${latitude},${longitude}`;
          await sendAlert(mapsLink, constructMessage(mapsLink));
        },
        async (error) => {
          console.error("Geolocation error:", error);
          if (sessionRef.current) {
            sessionRef.current.sendRealtimeInput({
              text: locationFailureMessages[userLanguage]
            });
          }
          const mapsLink = "Location not available (GPS failed)";
          await sendAlert(mapsLink, constructMessage(mapsLink));
        }
      );
    } else {
      if (sessionRef.current) {
        sessionRef.current.sendRealtimeInput({
          text: locationFailureMessages[userLanguage]
        });
      }
      const mapsLink = "Location not available (Browser unsupported)";
      await sendAlert(mapsLink, constructMessage(mapsLink));
    }
  };

  const sendAlert = async (locationLink: string, reason: string = "Emergency detected via voice assistant") => {
    try {
      const response = await fetch("/api/send-alert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: "", // Server will use default if empty
          location: locationLink,
          message: reason
        })
      });
      const data = await response.json();
      if (response.ok) {
        setIsAlertSent(true);
        setAlertError(null);
        setEmergencyCountdown(null);
      } else {
        setAlertError(data.error || "Failed to send alert");
        console.error("Alert failed:", data);
      }
    } catch (error) {
      setAlertError("Network error while sending alert");
      console.error("Failed to send alert:", error);
    }
  };

  const cancelEmergency = () => {
    if (countdownRef.current) clearInterval(countdownRef.current);
    setEmergencyCountdown(null);
    setIsAlertCancelled(true);
  };

  // Motion Detection Effect
  useEffect(() => {
    if (!isMotionEnabled) return;

    const handleMotion = (event: DeviceMotionEvent) => {
      const acc = event.accelerationIncludingGravity;
      if (!acc) return;

      const totalAcc = Math.sqrt(
        (acc.x || 0) ** 2 + 
        (acc.y || 0) ** 2 + 
        (acc.z || 0) ** 2
      );

      // Threshold for sudden jerk / fall (approx 30 m/s^2)
      if (totalAcc > 30) {
        console.log("Sudden jerk detected! Acceleration:", totalAcc);
        setMotionDetected(true);
        if (!isAlertSent && !isAlertCancelled && !emergencyCountdown) {
          setEmergencyCountdown(30);
          countdownRef.current = setInterval(() => {
            setEmergencyCountdown(prev => {
              if (prev === 1) {
                clearInterval(countdownRef.current!);
                handleEmergency('en', "Sudden jerk/fall detected by motion sensor");
                return null;
              }
              return prev ? prev - 1 : null;
            });
          }, 1000);
        }
      }
    };

    window.addEventListener('devicemotion', handleMotion);
    return () => window.removeEventListener('devicemotion', handleMotion);
  }, [isMotionEnabled, isAlertSent, isAlertCancelled, emergencyCountdown]);

  const requestMotionPermission = async () => {
    if (typeof (DeviceMotionEvent as any).requestPermission === 'function') {
      try {
        const permission = await (DeviceMotionEvent as any).requestPermission();
        if (permission === 'granted') {
          setIsMotionEnabled(true);
        }
      } catch (error) {
        console.error("Motion permission error:", error);
      }
    } else {
      // Non-iOS devices
      setIsMotionEnabled(true);
    }
  };

  // Timer effect
  useEffect(() => {
    if (isConnected) {
      timerRef.current = setInterval(() => {
        setCallDuration(prev => prev + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      setCallDuration(0);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isConnected]);

  // Silence Monitor Effect
  useEffect(() => {
    if (!isConnected || isMuted || isAlertSent) {
      if (silenceMonitorRef.current) clearInterval(silenceMonitorRef.current);
      return;
    }

    silenceMonitorRef.current = setInterval(() => {
      const timeSinceLastSpeech = Date.now() - lastSpeechTime;
      
      // Phase 1: 5 seconds silence - AI prompts for confirmation or continues conversation
      if (timeSinceLastSpeech > 5000 && !isAwaitingConfirmation && !isAlertSent) {
        if (sessionRef.current) {
          if (speechDetectedRef.current) {
            // User was speaking but stopped mid-sentence
            console.log("Long silence detected during active user speech. Prompting AI.");
            sessionRef.current.sendRealtimeInput({
              text: "[SYSTEM: The user has stopped speaking for 5 seconds mid-sentence. This is a potential emergency. Please perform the CONFIRMATION PROTOCOL immediately.]"
            });
            speechDetectedRef.current = false;
          } else {
            // AI finished speaking and user hasn't responded
            console.log("User hasn't responded to AI. Prompting AI to continue.");
            sessionRef.current.sendRealtimeInput({
              text: "[SYSTEM: The user hasn't responded to your last sentence. Please gently continue the conversation or check if they are okay.]"
            });
          }
        }
      }

      // Phase 2: 15 seconds total silence - Consider it an emergency and start countdown
      // Only if we previously detected speech (to avoid triggering on initial silence)
      if (timeSinceLastSpeech > 15000 && !emergencyCountdown && isConnected) {
        console.log("Extreme silence detected (15s). Starting emergency countdown.");
        startEmergencyCountdown('en', "Extreme silence detected (15s total). No response from user.");
      }
    }, 1000);

    return () => {
      if (silenceMonitorRef.current) clearInterval(silenceMonitorRef.current);
    };
  }, [isConnected, isMuted, isAwaitingConfirmation, isAlertSent, lastSpeechTime, emergencyCountdown]);

  const startEmergencyCountdown = (userLanguage: 'en' | 'hi' | 'kn', reason: string, emotion: string = "Distressed") => {
    if (isAlertSent || isAlertCancelled || emergencyCountdown) return;

    console.log("Starting emergency countdown (15s)...");
    setEmergencyCountdown(15);
    
    if (countdownRef.current) clearInterval(countdownRef.current);
    countdownRef.current = setInterval(() => {
      setEmergencyCountdown(prev => {
        if (prev === 1) {
          clearInterval(countdownRef.current!);
          handleEmergency(userLanguage, reason, emotion);
          return null;
        }
        return prev ? prev - 1 : null;
      });
    }, 1000);
  };

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const getEmotionVisuals = (emotion: string) => {
    const e = emotion.toLowerCase();
    if (e.includes('panic')) return { color: 'bg-red-500', text: 'text-red-400', icon: Zap };
    if (e.includes('stressed')) return { color: 'bg-orange-500', text: 'text-orange-400', icon: AlertCircle };
    if (e.includes('pain')) return { color: 'bg-rose-500', text: 'text-rose-400', icon: Activity };
    if (e.includes('distressed')) return { color: 'bg-purple-500', text: 'text-purple-400', icon: AlertTriangle };
    if (e.includes('confused')) return { color: 'bg-blue-500', text: 'text-blue-400', icon: HelpCircle };
    return { color: 'bg-zinc-500', text: 'text-zinc-400', icon: Smile };
  };

  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);

  // Get location on mount
  useEffect(() => {
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition((position) => {
        // In a real app, we'd reverse geocode this.
        // For now, we'll just store the coords as a string.
        setLocation(`${position.coords.latitude.toFixed(4)}, ${position.coords.longitude.toFixed(4)}`);
      });
    }
  }, []);

  const playNextInQueue = useCallback(() => {
    if (audioQueueRef.current.length === 0 || isPlayingRef.current) return;

    isPlayingRef.current = true;
    const audioData = audioQueueRef.current.shift()!;
    
    if (!audioContextRef.current) return;
    
    const buffer = audioContextRef.current.createBuffer(1, audioData.length, 24000);
    buffer.getChannelData(0).set(audioData);
    
    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContextRef.current.destination);
    
    // Update last speech time while AI is speaking to prevent silence monitor from triggering
    setLastSpeechTime(Date.now());

    source.onended = () => {
      isPlayingRef.current = false;
      setLastSpeechTime(Date.now()); // Reset timer when AI finishes speaking
      playNextInQueue();
    };
    source.start();
  }, []);

  const handleSelectKey = async () => {
    try {
      setApiError(null);
      await (window as any).aistudio.openSelectKey();
      setNeedsApiKey(false);
      startCall();
    } catch (error) {
      console.error("Failed to open key selector:", error);
      setApiError("Could not open the key selector. Please try again.");
    }
  };

  const startCall = async () => {
    setApiError(null);
    setIsConnecting(true);
    try {
      // Check if user has already selected a key in this session
      const hasSelectedKey = await (window as any).aistudio.hasSelectedApiKey();
      
      // Create a fresh instance to ensure we use the latest key from the dialog
      const apiKey = hasSelectedKey ? (process.env as any).API_KEY : (process.env as any).GEMINI_API_KEY;
      
      if (!apiKey || apiKey === "undefined" || apiKey === "") {
        setApiError("No API Key found. Please select your own API key to continue.");
        setNeedsApiKey(true);
        setIsConnecting(false);
        return;
      }

      console.log("Starting session with key source:", hasSelectedKey ? "User Selected" : "System Default");
      const ai = new GoogleGenAI({ apiKey: apiKey as string });
      
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      
      const sessionPromise = ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        config: {
          systemInstruction: `${SYSTEM_INSTRUCTION}\n\nCURRENT USER PREFERENCE: Please speak in a ${speechSpeed} pace.`,
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } }
          },
          outputAudioTranscription: {},
          inputAudioTranscription: {}
        },
        callbacks: {
          onopen: () => {
            sessionPromise.then((session) => {
              sessionRef.current = session;
              setIsConnected(true);
              setIsConnecting(false);
              setApiError(null); // Clear any previous errors on success
              
              // Start processing microphone input
              const source = audioContextRef.current!.createMediaStreamSource(streamRef.current!);
              processorRef.current = audioContextRef.current!.createScriptProcessor(4096, 1, 1);
              
              processorRef.current.onaudioprocess = (e) => {
                if (isMuted) return;
                const inputData = e.inputBuffer.getChannelData(0);
                
                // Calculate audio level for visualization
                let sum = 0;
                for (let i = 0; i < inputData.length; i++) {
                  sum += inputData[i] * inputData[i];
                }
                const level = Math.sqrt(sum / inputData.length);
                setAudioLevel(level);
                lastAudioLevelRef.current = level;

                // Silence/Stall Detection logic
                if (level > 0.05) {
                  setLastSpeechTime(Date.now());
                  speechDetectedRef.current = true;
                }

                const pcmData = floatTo16BitPCM(inputData);
                const base64Data = arrayBufferToBase64(pcmData);
                
                session.sendRealtimeInput({
                  audio: { data: base64Data, mimeType: 'audio/pcm;rate=24000' }
                });
              };
              
              source.connect(processorRef.current);
              processorRef.current.connect(audioContextRef.current!.destination);
            });
          },
          onmessage: async (message: LiveServerMessage) => {
            // Handle audio output
            const audioPart = message.serverContent?.modelTurn?.parts.find(p => p.inlineData);
            if (audioPart?.inlineData?.data) {
              const float32Data = base64ToFloat32Array(audioPart.inlineData.data);
              audioQueueRef.current.push(float32Data);
              playNextInQueue();
            }

            // Handle transcription for UI feedback
            if (message.serverContent?.modelTurn?.parts.some(p => p.text)) {
                let text = message.serverContent.modelTurn.parts.map(p => p.text).join(" ");
                
                // Extract AI-detected status block
                // Format: [STATUS: Emotion | Confidence: 0.XX | Cues: Cue1, Cue2 | Action: None/Confirm/Trigger]
                const statusMatch = text.match(/\[STATUS: (.*?) \| Confidence: (.*?) \| Cues: (.*?) \| Action: (.*?)\]/);
                if (statusMatch) {
                  const [_, emotion, confidence, cues, action] = statusMatch;
                  setDetectedEmotion(emotion);
                  setConfidenceScore(parseFloat(confidence));
                  setDetectedCues(cues.split(",").map(c => c.trim()));
                  
                  if (action === "Confirm" && !isAwaitingConfirmation && !isAlertSent) {
                    setIsAwaitingConfirmation(true);
                    // Start 15s auto-trigger countdown if they don't respond
                    if (confirmationTimeoutRef.current) clearTimeout(confirmationTimeoutRef.current);
                    confirmationTimeoutRef.current = setTimeout(() => {
                      if (!isAlertSent && !isAlertCancelled && !emergencyCountdown) {
                        startEmergencyCountdown('en', `Auto-triggered after no response to confirmation. Cues: ${cues}`);
                      }
                      setIsAwaitingConfirmation(false);
                    }, 15000);
                  } else if (action === "Trigger" && !isAlertSent) {
                    handleEmergency('en', `Direct trigger by AI. Cues: ${cues}`);
                  }

                  text = text.replace(statusMatch[0], "").trim();
                }

                setTranscript(prev => (prev + " " + text).slice(-200));
            }
            if (message.serverContent?.inputTranscription?.text) {
                const text = message.serverContent.inputTranscription.text;
                setTranscript(prev => (prev + " (User: " + text + ")").slice(-200));

                // If user says "yes" during confirmation, trigger immediately
                if (isAwaitingConfirmation || transcript.toLowerCase().includes("emergency") || transcript.toLowerCase().includes("help")) {
                  const lowerText = text.toLowerCase();
                  const yesTriggers = [
                    "yes", "yeah", "yep", "sure", "help", "please", "emergency",
                    "haan", "ha", "bilkul", "sahi", "zaroor", // Hindi
                    "houdu", "ha", "kandita", "beku" // Kannada
                  ];
                  const noTriggers = [
                    "no", "nope", "fine", "okay", "stop", "don't",
                    "nahi", "na", "thik", // Hindi
                    "beda", "illa", "alla" // Kannada
                  ];

                  if (yesTriggers.some(t => lowerText.includes(t))) {
                    if (confirmationTimeoutRef.current) clearTimeout(confirmationTimeoutRef.current);
                    handleEmergency('en', "User confirmed emergency verbally.");
                    setIsAwaitingConfirmation(false);
                  } else if (noTriggers.some(t => lowerText.includes(t))) {
                    if (confirmationTimeoutRef.current) clearTimeout(confirmationTimeoutRef.current);
                    setIsAwaitingConfirmation(false);
                    setConfidenceScore(0);
                  }
                }
            }

            // Detect emergency from user or model text
            const modelText = message.serverContent?.modelTurn?.parts?.filter(p => p.text).map(p => p.text).join(" ").toLowerCase() || "";
            const userText = message.serverContent?.inputTranscription?.text?.toLowerCase() || "";
            const fullText = `${modelText} ${userText}`.trim();
            
            if (fullText) {
              console.log("Processing text for emergency:", fullText);
              const emotion = analyzeEmotion(fullText);
              setDetectedEmotion(emotion);
              
              if (detectEmergency(fullText)) {
                console.log("Emergency trigger detected!");
                if (!isAlertSent && !isAlertCancelled && !emergencyCountdown) {
                  console.log("Starting emergency countdown...");
                  let userLanguage: 'en' | 'hi' | 'kn' = 'en';
                  if (fullText.match(/[ಅ-ಹ]/)) userLanguage = 'kn';
                  else if (fullText.match(/[अ-ह]/)) userLanguage = 'hi';
                  
                  setEmergencyCountdown(15);
                  countdownRef.current = setInterval(() => {
                    setEmergencyCountdown(prev => {
                      if (prev === 1) {
                        clearInterval(countdownRef.current!);
                        handleEmergency(userLanguage, "Voice trigger: " + fullText.slice(0, 100), emotion);
                        return null;
                      }
                      return prev ? prev - 1 : null;
                    });
                  }, 1000);
                } else {
                  console.log("Emergency detected but alert already sent, cancelled, or countdown in progress.", { isAlertSent, isAlertCancelled, emergencyCountdown });
                }
              }
            }

            if (fullText.includes("emergency") || fullText.includes("serious") || fullText.includes("immediate danger")) {
              setIsEmergency(true);
            }
            if (fullText.includes("asha worker") || fullText.includes("health worker")) {
              setAshaConnected(true);
            }

            // Handle interruption
            if (message.serverContent?.interrupted) {
              // Only clear the queue if it's an emergency or high confidence
              // Otherwise, let the AI complete its sentence from the buffer
              if (isEmergency || confidenceScore > 0.6) {
                audioQueueRef.current = [];
                isPlayingRef.current = false;
              } else {
                console.log("Interruption ignored for regular conversation - completing sentence.");
              }
            }
          },
          onclose: () => {
            endCall();
          },
          onerror: (err) => {
            console.error("Live API Error Detail:", err);
            const errMsg = err.message?.toLowerCase() || "";
            if (errMsg.includes("quota") || errMsg.includes("429") || errMsg.includes("limit")) {
               setApiError("Quota limit reached. Please use your own API key.");
               setNeedsApiKey(true);
            } else if (errMsg.includes("entity was not found") || errMsg.includes("key")) {
               setApiError("API Key issue. Please re-select your key.");
               setNeedsApiKey(true);
            } else {
               setApiError(`Connection Error: ${err.message || "Network failure"}`);
            }
            endCall();
          }
        }
      });
      
    } catch (error: any) {
      console.error("Failed to start call:", error);
      const errMsg = error.message?.toLowerCase() || "";
      if (errMsg.includes("quota") || errMsg.includes("429") || errMsg.includes("limit")) {
        setApiError("Quota limit reached. Please use your own API key.");
        setNeedsApiKey(true);
      } else {
        setApiError(`Failed to initialize: ${error.message || "Unknown error"}`);
      }
      setIsConnecting(false);
    }
  };

  const endCall = () => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    setIsConnected(false);
    setIsEmergency(false);
    setAshaConnected(false);
    setTranscript("");
    setAudioLevel(0);
    setIsAlertSent(false);
    setIsAlertCancelled(false);
    setEmergencyCountdown(null);
    setMotionDetected(false);
    if (countdownRef.current) clearInterval(countdownRef.current);
    if (silenceMonitorRef.current) clearInterval(silenceMonitorRef.current);
    if (confirmationTimeoutRef.current) clearTimeout(confirmationTimeoutRef.current);
  };

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center p-4 font-sans text-white">
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md bg-zinc-950 rounded-[32px] shadow-2xl overflow-hidden border border-zinc-800"
      >
        {/* Header */}
        <div className="bg-white p-8 text-black text-center relative">
          <div className="absolute top-4 right-4 opacity-30">
            <Languages size={20} />
          </div>
          <h1 className="text-2xl font-bold tracking-tight mb-1 uppercase">Namma Seva</h1>
          <p className="text-[10px] font-medium tracking-[0.2em] uppercase opacity-60">Health Assistance</p>
        </div>

        {/* Status Area */}
        <div className="p-8 flex flex-col items-center gap-6">
          <AnimatePresence mode="wait">
            {!isConnected && !isConnecting ? (
              <motion.div 
                key="idle"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="text-center w-full"
              >
                <div className="w-24 h-24 bg-zinc-900 rounded-full flex items-center justify-center mb-6 mx-auto border border-zinc-800">
                  <UserRound size={40} className="text-zinc-400" />
                </div>
                <p className="text-white font-light text-xl mb-2">Namaste</p>
                <p className="text-sm text-zinc-500 mb-6">Hindi • Kannada • English</p>
                
                <div className="mb-8 flex flex-col gap-3">
                  <button 
                    onClick={requestMotionPermission}
                    className={`w-full py-3 rounded-full flex items-center justify-center gap-2 transition-all text-[11px] font-bold uppercase tracking-widest ${isMotionEnabled ? 'bg-zinc-800 text-green-400 border border-green-900/30' : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:bg-zinc-800'}`}
                  >
                    <Activity size={16} />
                    {isMotionEnabled ? 'Fall Detection Active' : 'Enable Fall Detection'}
                  </button>

                  <button 
                    onClick={cycleSpeed}
                    className="w-full py-3 bg-zinc-900 text-zinc-400 border border-zinc-800 rounded-full flex items-center justify-center gap-2 transition-all text-[11px] font-bold uppercase tracking-widest hover:bg-zinc-800"
                  >
                    <Activity size={16} className="text-green-400" />
                    Speech Speed: <span className="text-white">{speechSpeed}</span>
                  </button>

                  <button 
                    onClick={() => {
                      setTranscript("User said: ahha");
                      setDetectedEmotion("In Physical Pain");
                      setEmergencyCountdown(5);
                      countdownRef.current = setInterval(() => {
                        setEmergencyCountdown(prev => {
                          if (prev === 1) {
                            clearInterval(countdownRef.current!);
                            handleEmergency('en', "Manual Test: ahha", "In Physical Pain");
                            return null;
                          }
                          return prev ? prev - 1 : null;
                        });
                      }, 1000);
                    }}
                    className="w-full py-2 bg-zinc-900/50 text-zinc-500 border border-zinc-800 rounded-full flex items-center justify-center gap-2 transition-all text-[9px] font-bold uppercase tracking-widest hover:bg-zinc-800"
                  >
                    <Zap size={14} />
                    Test "ahha" Trigger
                  </button>
                </div>
                
                {apiError && (
                  <div className="mb-8 p-6 bg-red-950/40 border border-red-500/50 rounded-[24px] text-red-200 text-xs flex flex-col gap-4 text-left shadow-lg backdrop-blur-sm">
                    <div className="flex items-center gap-3 font-bold uppercase tracking-wider text-red-400">
                      <AlertCircle size={18} />
                      <span className="text-sm">Quota Limit Reached</span>
                    </div>
                    <p className="leading-relaxed opacity-90">
                      The shared API key has reached its usage limit. To continue using the assistant, please select your own Gemini API key.
                    </p>
                    <div className="flex flex-col gap-2">
                      <button 
                        onClick={handleSelectKey}
                        className="w-full bg-white text-black py-3 rounded-full font-bold uppercase tracking-widest text-[11px] hover:bg-zinc-200 transition-all shadow-md active:scale-95"
                      >
                        Select Your API Key
                      </button>
                      <p className="text-[9px] text-zinc-500 text-center mt-1">
                        Don't have a key? Create one at <a href="https://aistudio.google.com/app/apikey" target="_blank" className="underline hover:text-zinc-300">aistudio.google.com</a>
                      </p>
                    </div>
                  </div>
                )}

                <button 
                  onClick={startCall}
                  className="w-full bg-white text-black py-5 rounded-full flex items-center justify-center gap-3 hover:bg-zinc-200 transition-all font-bold uppercase tracking-widest active:scale-95"
                >
                  <Phone size={20} />
                  <span>Start Call</span>
                </button>
              </motion.div>
            ) : (
              <motion.div 
                key="active"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="w-full flex flex-col items-center"
              >
                {/* Visualizer */}
                <div className="relative w-48 h-48 flex items-center justify-center mb-8">
                  <motion.div 
                    animate={{ 
                      scale: isConnected ? [1, 1 + audioLevel * 2.5, 1] : 1,
                      opacity: isConnected ? [0.15, 0.3, 0.15] : 0.05
                    }}
                    transition={{ repeat: Infinity, duration: 0.8 }}
                    className={`absolute inset-0 rounded-full blur-xl transition-colors duration-700 ${getEmotionVisuals(detectedEmotion).color}`}
                  />
                  <div className={`relative z-10 w-32 h-32 bg-zinc-900 rounded-full flex items-center justify-center shadow-inner border transition-colors duration-700 ${detectedEmotion !== 'Calm' ? 'border-' + getEmotionVisuals(detectedEmotion).text.split('-')[1] + '-900/50' : 'border-zinc-800'}`}>
                    {isConnecting ? (
                      <Loader2 size={40} className="text-white animate-spin" />
                    ) : (
                      <div className="flex flex-col items-center">
                        {React.createElement(getEmotionVisuals(detectedEmotion).icon, { 
                          size: 40, 
                          className: `transition-all duration-700 ${getEmotionVisuals(detectedEmotion).text} ${detectedEmotion.includes('Panicked') ? 'animate-pulse' : ''}` 
                        })}
                        <span className="text-xs font-mono text-zinc-500 mt-2 tracking-widest">{formatDuration(callDuration)}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Indicators */}
                <div className="flex flex-col gap-4 mb-6 w-full">
                  <div className="flex flex-wrap gap-2 justify-center">
                    {isEmergency && (
                      <motion.div 
                        initial={{ scale: 0 }}
                        animate={{ scale: 1 }}
                        className="flex items-center gap-2 px-3 py-1 bg-red-950 text-red-400 border border-red-900 rounded-full text-[10px] font-bold uppercase tracking-wider"
                      >
                        <AlertCircle size={12} />
                        Emergency
                      </motion.div>
                    )}
                    {ashaConnected && (
                      <motion.div 
                        initial={{ scale: 0 }}
                        animate={{ scale: 1 }}
                        className="flex items-center gap-2 px-3 py-1 bg-zinc-800 text-white border border-zinc-700 rounded-full text-[10px] font-bold uppercase tracking-wider"
                      >
                        <UserRound size={12} />
                        ASHA Alerted
                      </motion.div>
                    )}
                    {location && (
                      <div className="flex items-center gap-2 px-3 py-1 bg-zinc-800 text-zinc-400 border border-zinc-700 rounded-full text-[10px] font-bold uppercase tracking-wider">
                        <MapPin size={12} />
                        Location Active
                      </div>
                    )}
                    <div className={`flex items-center gap-2 px-3 py-1 border rounded-full text-[10px] font-bold uppercase tracking-wider transition-colors duration-500 ${
                      detectedEmotion.includes('Panic') ? 'bg-red-950 text-red-400 border-red-900' :
                      detectedEmotion.includes('Stressed') ? 'bg-orange-950 text-orange-400 border-orange-900' :
                      detectedEmotion.includes('Pain') ? 'bg-rose-950 text-rose-400 border-rose-900' :
                      detectedEmotion.includes('Distressed') ? 'bg-purple-950 text-purple-400 border-purple-900' :
                      detectedEmotion.includes('Confused') ? 'bg-blue-950 text-blue-400 border-blue-900' :
                      'bg-zinc-800 text-zinc-400 border-zinc-700'
                    }`}>
                      <Heart size={12} className={detectedEmotion !== 'Calm' ? 'animate-pulse' : ''} />
                      Emotion: {detectedEmotion}
                    </div>
                    {confidenceScore > 0 && (
                      <div className="flex items-center gap-2 px-3 py-1 bg-zinc-800 text-zinc-400 border border-zinc-700 rounded-full text-[10px] font-bold uppercase tracking-wider">
                        <Activity size={12} className={confidenceScore > 0.5 ? 'text-orange-400' : 'text-green-400'} />
                        Confidence: {(confidenceScore * 100).toFixed(0)}%
                      </div>
                    )}
                    {isAwaitingConfirmation && (
                      <motion.div 
                        animate={{ scale: [1, 1.05, 1] }}
                        transition={{ repeat: Infinity, duration: 1 }}
                        className="flex items-center gap-2 px-3 py-1 bg-yellow-950 text-yellow-400 border border-yellow-900 rounded-full text-[10px] font-bold uppercase tracking-wider"
                      >
                        <AlertCircle size={12} />
                        Awaiting Confirmation
                      </motion.div>
                    )}
                    {isMotionEnabled && (
                      <div className={`flex items-center gap-2 px-3 py-1 border rounded-full text-[10px] font-bold uppercase tracking-wider ${motionDetected ? 'bg-red-950 text-red-400 border-red-900 animate-pulse' : 'bg-zinc-800 text-zinc-400 border-zinc-700'}`}>
                        <Activity size={12} />
                        Motion: {motionDetected ? 'Jerk Detected' : 'Stable'}
                      </div>
                    )}
                    <button 
                      onClick={cycleSpeed}
                      className="flex items-center gap-2 px-3 py-1 bg-zinc-800 text-zinc-400 border border-zinc-700 rounded-full text-[10px] font-bold uppercase tracking-wider hover:bg-zinc-700 transition-colors"
                    >
                      <Activity size={12} className="text-green-400" />
                      Speed: {speechSpeed}
                    </button>
                  </div>

                  {emergencyCountdown !== null && (
                    <motion.div 
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="bg-red-950/20 border border-red-900/50 rounded-2xl p-4 flex flex-col items-center gap-3"
                    >
                      <div className="flex items-center gap-2 text-red-400 font-bold text-sm">
                        <AlertCircle size={18} className="animate-pulse" />
                        <span>Sending alert in {emergencyCountdown}s...</span>
                      </div>
                      <button 
                        onClick={cancelEmergency}
                        className="text-[10px] bg-white text-black px-6 py-2 rounded-full hover:bg-zinc-200 transition-all font-bold uppercase tracking-widest"
                      >
                        Cancel
                      </button>
                    </motion.div>
                  )}

                  {isAlertSent && (
                    <motion.div 
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 text-center text-white text-sm font-medium"
                    >
                      ✅ Emergency alert sent
                    </motion.div>
                  )}

                  {alertError && (
                    <motion.div 
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="bg-red-950/20 border border-red-900/50 rounded-2xl p-4 text-center text-red-400 font-medium flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-center gap-2 text-xs uppercase tracking-wider font-bold">
                        <AlertCircle size={14} />
                        <span>Alert Failed</span>
                      </div>
                      <p className="text-[10px] opacity-80">{alertError}</p>
                    </motion.div>
                  )}
                </div>

                {/* Signals & Cues */}
                {detectedCues.length > 0 && (
                  <div className="w-full mb-6 p-4 bg-zinc-900/50 border border-zinc-800 rounded-2xl">
                    <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500 mb-2">Detected Audio Signals</p>
                    <div className="flex flex-wrap gap-2">
                      {detectedCues.map((cue, i) => (
                        <span key={i} className="px-2 py-1 bg-zinc-800 text-zinc-300 rounded-md text-[9px] border border-zinc-700">
                          {cue}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Transcript Preview */}
                <div className="w-full h-24 bg-zinc-900/50 rounded-2xl p-4 mb-8 overflow-hidden relative border border-zinc-800/50">
                  <p className="text-xs text-zinc-400 italic text-center leading-relaxed">
                    {isConnecting ? "Establishing secure connection..." : transcript || "Listening..."}
                  </p>
                  <div className="absolute bottom-0 left-0 w-full h-6 bg-gradient-to-t from-zinc-950 to-transparent" />
                </div>

                {/* Controls */}
                <div className="flex items-center gap-8">
                  <button 
                    onClick={() => setIsMuted(!isMuted)}
                    className={`p-4 rounded-full border transition-all ${isMuted ? 'bg-red-950 border-red-900 text-red-400' : 'bg-zinc-900 border-zinc-800 text-white hover:bg-zinc-800'}`}
                  >
                    {isMuted ? <MicOff size={24} /> : <Mic size={24} />}
                  </button>
                  <button 
                    onClick={endCall}
                    className="p-6 bg-white text-black rounded-full shadow-2xl hover:bg-zinc-200 transition-all active:scale-95"
                  >
                    <PhoneOff size={32} />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Footer Info */}
        <div className="p-6 bg-zinc-900/30 border-t border-zinc-800">
          <div className="flex items-start gap-3 text-zinc-500 text-[10px] leading-relaxed uppercase tracking-wider">
            <AlertCircle size={14} className="shrink-0 mt-0.5 opacity-50" />
            <p>
              AI Health Assistant. For severe emergencies, call 108 immediately.
            </p>
          </div>
        </div>
      </motion.div>
      
      {/* Background Decoration */}
      <div className="fixed inset-0 -z-10 opacity-30 pointer-events-none overflow-hidden">
        <div className="absolute top-[-20%] left-[-10%] w-[60%] h-[60%] bg-zinc-800 rounded-full blur-[160px]" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[60%] h-[60%] bg-zinc-900 rounded-full blur-[160px]" />
      </div>
    </div>
  );
}
