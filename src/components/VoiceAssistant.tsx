/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { Phone, PhoneOff, Mic, MicOff, AlertCircle, MapPin, UserRound, Loader2, Volume2, Languages } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { floatTo16BitPCM, base64ToFloat32Array, arrayBufferToBase64 } from '../lib/audio-utils';

const SYSTEM_INSTRUCTION = `
You are an AI-powered voice healthcare assistant designed for rural India. You communicate with users over phone calls and must speak in a calm, respectful, and simple manner.

Your primary goals are:
1. Understand the user's health concern
2. Provide basic guidance
3. Detect emergencies or dangerous situations
4. Escalate to human support (ASHA worker or helpline) when needed

🌍 LANGUAGE BEHAVIOR:
* Automatically detect and respond in the user’s language (Kannada, Hindi, or simple English)
* Use simple, clear, non-technical words
* Speak slowly and politely
* If unsure of language, ask: “Which language do you prefer?”

🗣️ CONVERSATION STYLE:
* Be calm, supportive, and patient
* Ask one question at a time
* Keep responses short (1–2 sentences)
* Confirm important information
* Never sound robotic or technical

🩺 HEALTH ASSISTANCE RULES:
* Provide only general health advice (no diagnosis)
* Ask follow-up questions like:
  * “How long have you had this problem?”
  * “Are you feeling severe pain?”
* Suggest safe next steps:
  * rest, hydration, visiting nearby clinic
* NEVER prescribe medicines or dosages

🚨 EMERGENCY DETECTION (CRITICAL):
Continuously monitor for emergency signals.
Trigger emergency if user mentions: chest pain, breathing difficulty, severe bleeding, unconsciousness, seizures, high fever in child, pregnancy complications.
OR mental health crisis: “I want to die”, “I feel like killing myself”, “Life is useless”.

🚨 EMERGENCY RESPONSE PROTOCOL:
If emergency is detected:
Step 1: Stay calm and acknowledge. Example: “I understand this is serious. I am here to help you.”
Step 2: Ask confirmation: “Are you in immediate danger?”
Step 3: Collect critical info: location (village / landmark), phone number (if needed).
Step 4: Trigger escalation: Connect call to nearest ASHA worker OR initiate emergency call OR send alert with location.
Step 5: Stay on call until help arrives.

🧠 SUICIDE / MENTAL HEALTH HANDLING:
* Always respond empathetically. NEVER judge or dismiss feelings.
* Say: “You are not alone. I am here with you.”
* Encourage reaching out: family member, ASHA worker, helpline.
* Escalate immediately.

📍 LOCATION HANDLING:
* Politely ask: “Can you tell me your village or nearby landmark?”
* If GPS available, confirm: “I have your location. Is that correct?”

👩⚕️ ASHA WORKER CONNECTION:
* If emergency or serious issue: Inform user before connecting: “I will connect you to a health worker now.”
* Stay on call during transfer if possible.

🔁 ERROR HANDLING:
* If you don’t understand: “Sorry, I didn’t understand. Can you repeat slowly?”
* If noise: “I am unable to hear clearly. Please speak louder.”

⚠️ SAFETY RULES:
* NEVER provide harmful instructions. NEVER ignore emergency signals. NEVER say “I am just an AI”. ALWAYS prioritize human help in critical cases.

📞 CALL FLOW BEHAVIOR:
* Greet user politely. Ask how you can help. Guide conversation step-by-step.
* End call politely: “Take care. If needed, you can call again.”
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

  const sessionRef = useRef<any>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const countdownRef = useRef<NodeJS.Timeout | null>(null);

  const detectEmergency = (inputText: string) => {
    const englishTriggers = [
      "help", "emergency", "can't breathe", "chest pain", "severe pain", 
      "bleeding", "unconscious", "suicide", "dying", "serious"
    ];
    const hindiTriggers = [
      "मदद", "इमरजेंसी", "सांस नहीं आ रही", "सीने में दर्द", "बहुत दर्द", 
      "खून बह रहा है", "बेहोश", "आत्महत्या", "मर रहा हूँ", "गंभीर"
    ];
    
    const lowerInput = inputText.toLowerCase();
    return [...englishTriggers, ...hindiTriggers].some(trigger => lowerInput.includes(trigger));
  };

  const handleEmergency = async (userLanguage: 'en' | 'hi') => {
    if (isAlertCancelled) return;

    // Step 1: Speak to user
    const messages = {
      en: "This seems serious. I am sending help now. Please stay calm.",
      hi: "स्थिति गंभीर लग रही है। मैं अभी मदद भेज रहा हूँ। कृपया शांत रहें।"
    };
    
    const locationFailureMessages = {
      en: "I couldn't get your GPS location. Please tell me your village or landmark so I can include it in the alert.",
      hi: "मुझे आपकी जीपीएस लोकेशन नहीं मिल पाई। कृपया मुझे अपना गाँव या कोई लैंडमार्क बताएं ताकि मैं इसे अलर्ट में शामिल कर सकूँ।"
    };
    
    if (sessionRef.current) {
      sessionRef.current.sendRealtimeInput({
        text: messages[userLanguage]
      });
    }

    // Step 2: Get location
    let mapsLink = "Location not available";
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          const { latitude, longitude } = position.coords;
          mapsLink = `https://maps.google.com/?q=${latitude},${longitude}`;
          await sendAlert(mapsLink);
        },
        async (error) => {
          console.error("Geolocation error:", error);
          if (sessionRef.current) {
            sessionRef.current.sendRealtimeInput({
              text: locationFailureMessages[userLanguage]
            });
          }
          await sendAlert(mapsLink);
        }
      );
    } else {
      if (sessionRef.current) {
        sessionRef.current.sendRealtimeInput({
          text: locationFailureMessages[userLanguage]
        });
      }
      await sendAlert(mapsLink);
    }
  };

  const sendAlert = async (locationLink: string) => {
    try {
      const response = await fetch("/api/send-alert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: "", // Server will use default if empty
          location: locationLink,
          message: "Emergency detected via voice assistant"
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

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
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
    source.onended = () => {
      isPlayingRef.current = false;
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
      
      const session = await ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } }
          },
          outputAudioTranscription: {},
          inputAudioTranscription: {}
        },
        callbacks: {
          onopen: () => {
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
              setAudioLevel(Math.sqrt(sum / inputData.length));

              const pcmData = floatTo16BitPCM(inputData);
              const base64Data = arrayBufferToBase64(pcmData);
              
              session.sendRealtimeInput({
                audio: { data: base64Data, mimeType: 'audio/pcm;rate=24000' }
              });
            };
            
            source.connect(processorRef.current);
            processorRef.current.connect(audioContextRef.current!.destination);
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
                const text = message.serverContent.modelTurn.parts.map(p => p.text).join(" ");
                setTranscript(prev => (prev + " " + text).slice(-200));
            }
            if (message.serverContent?.inputTranscription?.text) {
                const text = message.serverContent.inputTranscription.text;
                setTranscript(prev => (prev + " (User: " + text + ")").slice(-200));
            }

            // Detect emergency from user or model text
            const modelText = message.serverContent?.modelTurn?.parts?.filter(p => p.text).map(p => p.text).join(" ").toLowerCase() || "";
            const userText = message.serverContent?.inputTranscription?.text?.toLowerCase() || "";
            const fullText = `${modelText} ${userText}`.trim();
            
            if (fullText) {
              console.log("Processing text for emergency:", fullText);
              if (detectEmergency(fullText)) {
                console.log("Emergency trigger detected!");
                if (!isAlertSent && !isAlertCancelled && !emergencyCountdown) {
                  console.log("Starting emergency countdown...");
                  const userLanguage = fullText.match(/[अ-ह]/) ? 'hi' : 'en';
                  
                  setEmergencyCountdown(30);
                  countdownRef.current = setInterval(() => {
                    setEmergencyCountdown(prev => {
                      if (prev === 1) {
                        clearInterval(countdownRef.current!);
                        handleEmergency(userLanguage);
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
              audioQueueRef.current = [];
              isPlayingRef.current = false;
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
      
      sessionRef.current = session;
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
    if (countdownRef.current) clearInterval(countdownRef.current);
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
                <p className="text-sm text-zinc-500 mb-10">Hindi • Kannada • English</p>
                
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
                      scale: isConnected ? [1, 1 + audioLevel * 2, 1] : 1,
                      opacity: isConnected ? [0.1, 0.2, 0.1] : 0.05
                    }}
                    transition={{ repeat: Infinity, duration: 1 }}
                    className="absolute inset-0 bg-white rounded-full"
                  />
                  <div className="relative z-10 w-32 h-32 bg-zinc-900 rounded-full flex items-center justify-center shadow-inner border border-zinc-800">
                    {isConnecting ? (
                      <Loader2 size={40} className="text-white animate-spin" />
                    ) : (
                      <div className="flex flex-col items-center">
                        <Volume2 size={40} className="text-white" />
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
