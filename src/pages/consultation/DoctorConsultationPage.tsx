import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useApp } from '../../context/AppContext';
import { API_BASE_URL } from '../../config';
import {
  Video,
  Mic,
  MicOff,
  VideoOff,
  PhoneOff,
  Copy,
  Check,
  Stethoscope,
  User,
  ShieldCheck,
  AlertCircle,
  Clock,
  RefreshCw,
  Sparkles,
  Lock,
  ArrowRight,
  Radio,
  SwitchCamera,
  Maximize2,
  LayoutGrid,
  VolumeX,
  Info,
  CheckCircle2,
} from 'lucide-react';

const DEFAULT_ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: ['stun:stun2.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  ],
  iceCandidatePoolSize: 10,
};

interface DoctorConsultationPageProps {
  initialRole?: 'patient' | 'doctor';
}

/**
 * Safe clipboard helper for secure and non-secure contexts (e.g. mobile HTTP dev vs HTTPS prod).
 */
const copyToClipboard = async (text: string): Promise<boolean> => {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn('[Clipboard] navigator.clipboard write failed, using fallback:', err);
  }

  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-999999px';
    textArea.style.top = '-999999px';
    textArea.setAttribute('readonly', '');
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch (fallbackErr) {
    console.warn('[Clipboard] execCommand fallback failed:', fallbackErr);
    return false;
  }
};

/**
 * Translate browser media capture errors into human-friendly explanations.
 */
const getFriendlyPermissionError = (err: any): string => {
  const name = err?.name || '';
  const message = err?.message || '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera and microphone access was denied. Please allow camera and microphone permissions in your browser address bar (click the lock or camera icon) and reload.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera or microphone hardware found on this device. Please connect a webcam or headset.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera or microphone is currently in use by another application or tab. Please close other video apps and retry.';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'The requested camera resolution or facing mode is not supported by your camera hardware.';
  }
  if (name === 'SecurityError') {
    return 'Media access is blocked due to security policies. In production, HTTPS is required for camera and microphone access.';
  }
  if (name === 'TypeError') {
    return 'Invalid media constraints or unsupported browser environment.';
  }
  return `Unable to access camera or microphone: ${message || 'Unknown device error'}`;
};

export const DoctorConsultationPage: React.FC<DoctorConsultationPageProps> = ({ initialRole }) => {
  const { role: contextRole, currentPatient } = useApp();
  const currentRole: 'patient' | 'doctor' = initialRole || (contextRole === 'doctor' ? 'doctor' : 'patient');

  // Consultation Session State
  const [sessionState, setSessionState] = useState<'lobby' | 'permission_check' | 'waiting' | 'in_call' | 'ended'>('lobby');
  const [roomId, setRoomId] = useState<string>('');
  const [inputRoomId, setInputRoomId] = useState<string>('');
  const [participantName, setParticipantName] = useState<string>(
    currentRole === 'doctor' ? 'Dr. Vikramaditya Rao' : currentPatient?.name || 'Rajesh Sharma'
  );
  const [peerName, setPeerName] = useState<string>(
    currentRole === 'doctor' ? currentPatient?.name || 'Patient' : 'Dr. Vikramaditya Rao'
  );

  // Media & Device State
  const [micEnabled, setMicEnabled] = useState<boolean>(true);
  const [cameraEnabled, setCameraEnabled] = useState<boolean>(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [hasMultipleCameras, setHasMultipleCameras] = useState<boolean>(false);
  const [isSwitchingCamera, setIsSwitchingCamera] = useState<boolean>(false);
  const [hasCameraPermission, setHasCameraPermission] = useState<boolean | null>(null);
  const [hasMicPermission, setHasMicPermission] = useState<boolean | null>(null);
  const [permissionError, setPermissionError] = useState<string | null>(null);

  // WebRTC Connection State
  const [connectionStatus, setConnectionStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'failed'>('disconnected');
  const [iceServersConfig, setIceServersConfig] = useState<RTCConfiguration>(DEFAULT_ICE_SERVERS);
  const [hasTurnRelay, setHasTurnRelay] = useState<boolean>(false);
  const [iceNotice, setIceNotice] = useState<string>('Standard Public STUN (NAT traversal)');
  const [callDuration, setCallDuration] = useState<number>(0);
  const [copiedRoomId, setCopiedRoomId] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [audioAutoplayBlocked, setAudioAutoplayBlocked] = useState<boolean>(false);

  // Layout View Mode: 'stage' (Zoom-style main stage + PiP) vs 'grid' (side-by-side)
  const [layoutMode, setLayoutMode] = useState<'stage' | 'grid'>('stage');

  // WebRTC & DOM Refs
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const pollingIntervalRef = useRef<any>(null);
  const callTimerRef = useRef<any>(null);
  const iceCandidatesQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const isInitiatorRef = useRef<boolean>(false);
  const activeRoomIdRef = useRef<string>('');

  // 1. Generate unique room ID on mount for patient
  useEffect(() => {
    if (!roomId) {
      const randDigits = Math.floor(100000 + Math.random() * 900000);
      setRoomId(`RECOVERAI-${randDigits}`);
    }
  }, [roomId]);

  // 2. Fetch ICE Server configuration from backend (Public STUN + any configured TURN)
  useEffect(() => {
    const fetchIceConfig = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/consultation/ice_config`);
        if (res.ok) {
          const data = await res.json();
          if (data.iceServers && Array.isArray(data.iceServers)) {
            setIceServersConfig({ iceServers: data.iceServers, iceCandidatePoolSize: 10 });
          }
          if (typeof data.hasTurn === 'boolean') {
            setHasTurnRelay(data.hasTurn);
          }
          if (data.notice) {
            setIceNotice(data.notice);
          }
        }
      } catch {
        // Fallback to DEFAULT_ICE_SERVERS
      }
    };
    fetchIceConfig();
  }, []);

  // 3. Detect multiple camera devices for camera switching
  useEffect(() => {
    const checkCameras = async () => {
      try {
        if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === 'videoinput');
          setHasMultipleCameras(videoInputs.length > 1);
        }
      } catch {
        // Ignore device inspection error
      }
    };
    checkCameras();
  }, [hasCameraPermission]);

  // 4. Format call duration MM:SS
  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // 5. Copy Room ID to Clipboard
  const handleCopyRoomId = async () => {
    const code = roomId || inputRoomId;
    if (!code) return;
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopiedRoomId(true);
      setTimeout(() => setCopiedRoomId(false), 2500);
    }
  };

  // ============================================================================
  // MEDIA DEVICE & PERMISSION HANDLING
  // ============================================================================
  const requestMediaPermissions = async (requestedFacingMode: 'user' | 'environment' = facingMode): Promise<MediaStream | null> => {
    setPermissionError(null);
    setErrorMessage(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setPermissionError('WebRTC camera and microphone capture is not supported in this browser environment.');
      return null;
    }

    try {
      // Attempt with ideal resolution and selected facing mode
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: requestedFacingMode,
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
        },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      setHasCameraPermission(true);
      setHasMicPermission(true);
      localStreamRef.current = stream;

      // Attach stream to local preview if video element is ready
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      return stream;
    } catch (err: any) {
      // Fallback: retry with basic constraints if resolution/constraints failed
      if (err?.name === 'OverconstrainedError') {
        try {
          const fallbackStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: true,
          });
          setHasCameraPermission(true);
          setHasMicPermission(true);
          localStreamRef.current = fallbackStream;
          if (localVideoRef.current) {
            localVideoRef.current.srcObject = fallbackStream;
          }
          return fallbackStream;
        } catch (fbErr) {
          const friendly = getFriendlyPermissionError(fbErr);
          setPermissionError(friendly);
          setHasCameraPermission(false);
          setHasMicPermission(false);
          return null;
        }
      }

      const friendly = getFriendlyPermissionError(err);
      setPermissionError(friendly);
      setHasCameraPermission(false);
      setHasMicPermission(false);
      return null;
    }
  };

  // Toggle Microphone Mute/Unmute
  const toggleMicrophone = () => {
    if (localStreamRef.current) {
      const audioTracks = localStreamRef.current.getAudioTracks();
      const newState = !micEnabled;
      audioTracks.forEach((track) => {
        track.enabled = newState;
      });
      setMicEnabled(newState);
    }
  };

  // Toggle Camera Video ON/OFF
  const toggleCamera = () => {
    if (localStreamRef.current) {
      const videoTracks = localStreamRef.current.getVideoTracks();
      const newState = !cameraEnabled;
      videoTracks.forEach((track) => {
        track.enabled = newState;
      });
      setCameraEnabled(newState);
    }
  };

  // Switch Camera (Front <-> Back on mobile or between multiple webcams)
  const handleSwitchCamera = async () => {
    if (isSwitchingCamera) return;
    setIsSwitchingCamera(true);

    const nextMode = facingMode === 'user' ? 'environment' : 'user';

    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false, // Keep current audio track unchanged
      });

      const newVideoTrack = newStream.getVideoTracks()[0];
      if (newVideoTrack && localStreamRef.current) {
        const oldVideoTrack = localStreamRef.current.getVideoTracks()[0];
        if (oldVideoTrack) {
          localStreamRef.current.removeTrack(oldVideoTrack);
          oldVideoTrack.stop();
        }
        localStreamRef.current.addTrack(newVideoTrack);
        newVideoTrack.enabled = cameraEnabled;

        // Replace track in active RTCPeerConnection without breaking call
        if (peerConnectionRef.current) {
          const senders = peerConnectionRef.current.getSenders();
          const videoSender = senders.find((s) => s.track && s.track.kind === 'video');
          if (videoSender) {
            await videoSender.replaceTrack(newVideoTrack);
          }
        }

        if (localVideoRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
        }

        setFacingMode(nextMode);
      }
    } catch (err) {
      console.warn('[CameraSwitch] Unable to switch facing mode:', err);
    } finally {
      setIsSwitchingCamera(false);
    }
  };

  // Unlock mobile audio autoplay if blocked by browser policy
  const handleUnlockAudio = () => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.play().then(() => {
        setAudioAutoplayBlocked(false);
      }).catch((e) => {
        console.warn('[AudioUnlock] User gesture play error:', e);
      });
    }
  };

  // ============================================================================
  // WEBRTC SIGNALING & PEER CONNECTION
  // ============================================================================
  const createPeerConnection = (stream: MediaStream, targetRoomId: string): RTCPeerConnection => {
    // Close existing connection if any
    if (peerConnectionRef.current) {
      try {
        peerConnectionRef.current.close();
      } catch {
        // ignore
      }
      peerConnectionRef.current = null;
    }

    const pc = new RTCPeerConnection(iceServersConfig);
    peerConnectionRef.current = pc;
    activeRoomIdRef.current = targetRoomId;

    // Add local tracks to WebRTC peer connection
    stream.getTracks().forEach((track) => {
      pc.addTrack(track, stream);
    });

    // Send local ICE candidates to backend signaling queue
    pc.onicecandidate = (event) => {
      if (event.candidate && targetRoomId) {
        fetch(`${API_BASE_URL}/api/consultation/signal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room_id: targetRoomId,
            sender_role: currentRole,
            type: 'ice-candidate',
            payload: event.candidate.toJSON(),
          }),
        }).catch((e) => console.warn('[WebRTC] ICE candidate dispatch failed:', e));
      }
    };

    // Receive remote tracks from peer
    pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        const remoteStream = event.streams[0];
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = remoteStream;
          const playPromise = remoteVideoRef.current.play();
          if (playPromise !== undefined) {
            playPromise.catch((err) => {
              console.warn('[WebRTC] Autoplay restricted by browser policy:', err);
              setAudioAutoplayBlocked(true);
            });
          }
        }
      }
    };

    // Monitor Connection State
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      switch (state) {
        case 'connected':
          setConnectionStatus('connected');
          setSessionState('in_call');
          setAudioAutoplayBlocked(false);
          break;
        case 'connecting':
          setConnectionStatus('connecting');
          break;
        case 'disconnected':
          setConnectionStatus('reconnecting');
          break;
        case 'failed':
          setConnectionStatus('failed');
          break;
        case 'closed':
          setConnectionStatus('disconnected');
          break;
      }
    };

    // Monitor ICE Connection State
    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') {
        setConnectionStatus('connected');
        setSessionState('in_call');
      } else if (iceState === 'disconnected') {
        setConnectionStatus('reconnecting');
      } else if (iceState === 'failed') {
        setConnectionStatus('failed');
      }
    };

    return pc;
  };

  // Helper to drain queued ICE candidates safely
  const drainQueuedIceCandidates = async (pc: RTCPeerConnection) => {
    while (iceCandidatesQueueRef.current.length > 0) {
      const cand = iceCandidatesQueueRef.current.shift();
      if (cand) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch (e) {
          console.warn('[WebRTC] Error adding queued ICE candidate:', e);
        }
      }
    }
  };

  // Start Signaling Polling Loop
  const startSignalingPolling = useCallback((activeRoomId: string) => {
    if (pollingIntervalRef.current) {
      clearInterval(pollingIntervalRef.current);
    }

    pollingIntervalRef.current = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/consultation/poll?room_id=${activeRoomId}&role=${currentRole}`);
        if (!res.ok) return;

        const data = await res.json();
        if (!data.success) return;

        if (data.peer_info?.name) {
          setPeerName(data.peer_info.name);
        }

        const pc = peerConnectionRef.current;
        const messages: any[] = data.messages || [];

        for (const msg of messages) {
          if (msg.type === 'peer_joined') {
            // Patient (initiator) creates and sends offer when Doctor joins
            if (isInitiatorRef.current && pc && pc.signalingState === 'stable') {
              try {
                const offer = await pc.createOffer({
                  offerToReceiveAudio: true,
                  offerToReceiveVideo: true,
                });
                await pc.setLocalDescription(offer);

                await fetch(`${API_BASE_URL}/api/consultation/signal`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    room_id: activeRoomId,
                    sender_role: currentRole,
                    type: 'offer',
                    payload: { type: offer.type, sdp: offer.sdp },
                  }),
                });
              } catch (offerErr) {
                console.warn('[WebRTC] Create offer error:', offerErr);
              }
            }
          } else if (msg.type === 'offer') {
            // Doctor receives offer -> setRemoteDescription, drain candidates, create answer, setLocalDescription
            if (pc) {
              try {
                await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
                await drainQueuedIceCandidates(pc);

                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);

                await fetch(`${API_BASE_URL}/api/consultation/signal`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    room_id: activeRoomId,
                    sender_role: currentRole,
                    type: 'answer',
                    payload: { type: answer.type, sdp: answer.sdp },
                  }),
                });
              } catch (ansErr) {
                console.warn('[WebRTC] Handle offer / create answer error:', ansErr);
              }
            }
          } else if (msg.type === 'answer') {
            // Patient receives answer -> setRemoteDescription, drain candidates
            if (pc && pc.signalingState === 'have-local-offer') {
              try {
                await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
                await drainQueuedIceCandidates(pc);
              } catch (remoteDescErr) {
                console.warn('[WebRTC] Set remote answer error:', remoteDescErr);
              }
            }
          } else if (msg.type === 'ice-candidate') {
            // ICE candidate received
            if (pc && pc.remoteDescription && pc.remoteDescription.type) {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(msg.payload));
              } catch (e) {
                console.warn('[WebRTC] Add ICE candidate error:', e);
              }
            } else {
              iceCandidatesQueueRef.current.push(msg.payload);
            }
          } else if (msg.type === 'peer_left' || msg.type === 'end_call') {
            setErrorMessage(`${peerName || 'Remote participant'} has ended the consultation.`);
            cleanupCall();
            setSessionState('ended');
          }
        }
      } catch (err) {
        console.warn('[Signaling] Poll error:', err);
      }
    }, 750);
  }, [currentRole, peerName]);

  // ============================================================================
  // PATIENT FLOW: CREATE ROOM & START CONSULTATION
  // ============================================================================
  const handleStartPatientConsultation = async () => {
    setPermissionError(null);
    setErrorMessage(null);

    // 1. Request camera and mic permissions
    const stream = await requestMediaPermissions();
    if (!stream) {
      setSessionState('permission_check');
      return;
    }

    const activeRoom = roomId || `RECOVERAI-${Math.floor(100000 + Math.random() * 900000)}`;
    setRoomId(activeRoom);
    isInitiatorRef.current = true;

    // 2. Register room in backend
    try {
      await fetch(`${API_BASE_URL}/api/consultation/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_id: activeRoom,
          patient_id: currentPatient?.id || 'P-101',
          patient_name: participantName,
        }),
      });
    } catch {
      // Offline fallback
    }

    // 3. Initialize WebRTC peer connection
    createPeerConnection(stream, activeRoom);

    // 4. Start signaling polling
    startSignalingPolling(activeRoom);

    // 5. Update state to waiting for doctor
    setSessionState('waiting');
  };

  // ============================================================================
  // DOCTOR FLOW: JOIN ROOM & CONNECT
  // ============================================================================
  const handleJoinDoctorConsultation = async () => {
    setPermissionError(null);
    setErrorMessage(null);

    const targetRoom = (inputRoomId || roomId).trim().toUpperCase();
    if (!targetRoom) {
      setErrorMessage('Please enter a valid Consultation Room ID.');
      return;
    }

    // 1. Check if room exists
    try {
      const roomCheck = await fetch(`${API_BASE_URL}/api/consultation/room/${targetRoom}`);
      if (!roomCheck.ok) {
        setErrorMessage(`Consultation Room '${targetRoom}' not found. Please verify the code with the patient.`);
        return;
      }
    } catch {
      // Proceed gracefully
    }

    // 2. Request camera & mic permissions
    const stream = await requestMediaPermissions();
    if (!stream) {
      setSessionState('permission_check');
      return;
    }

    isInitiatorRef.current = false;
    setRoomId(targetRoom);

    // 3. Join consultation room in backend
    try {
      await fetch(`${API_BASE_URL}/api/consultation/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_id: targetRoom,
          role: currentRole,
          name: participantName,
        }),
      });
    } catch {
      // Offline fallback
    }

    // 4. Create WebRTC Peer Connection
    createPeerConnection(stream, targetRoom);

    // 5. Start signaling polling
    startSignalingPolling(targetRoom);

    // 6. Move into connecting / in_call state
    setSessionState('in_call');
    setConnectionStatus('connecting');
  };

  // Retry / Reconnect WebRTC connection safely
  const handleRetryConnection = async () => {
    const activeRoom = roomId || inputRoomId;
    if (!activeRoom) return;

    setConnectionStatus('connecting');
    setErrorMessage(null);

    if (localStreamRef.current) {
      createPeerConnection(localStreamRef.current, activeRoom);
      startSignalingPolling(activeRoom);
    } else {
      const stream = await requestMediaPermissions();
      if (stream) {
        createPeerConnection(stream, activeRoom);
        startSignalingPolling(activeRoom);
      }
    }
  };

  // ============================================================================
  // CALL TIMER & CLEANUP
  // ============================================================================
  useEffect(() => {
    if (sessionState === 'in_call' && connectionStatus === 'connected') {
      callTimerRef.current = setInterval(() => {
        setCallDuration((prev) => prev + 1);
      }, 1000);
    } else {
      if (callTimerRef.current) clearInterval(callTimerRef.current);
    }
    return () => {
      if (callTimerRef.current) clearInterval(callTimerRef.current);
    };
  }, [sessionState, connectionStatus]);

  // Clean up all tracks and WebRTC resources
  const cleanupCall = useCallback(() => {
    // 1. Stop all media tracks to turn off camera & mic hardware lights
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      localStreamRef.current = null;
    }

    // 2. Disconnect video DOM sources
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;

    // 3. Close WebRTC PeerConnection
    if (peerConnectionRef.current) {
      try {
        peerConnectionRef.current.close();
      } catch {
        // ignore
      }
      peerConnectionRef.current = null;
    }

    // 4. Clear polling intervals and timers
    if (pollingIntervalRef.current) {
      clearInterval(pollingIntervalRef.current);
      pollingIntervalRef.current = null;
    }
    if (callTimerRef.current) {
      clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }

    iceCandidatesQueueRef.current = [];
    isInitiatorRef.current = false;
    activeRoomIdRef.current = '';
  }, []);

  // End Call Handler
  const handleEndCall = async () => {
    const activeRoom = roomId || inputRoomId;
    if (activeRoom) {
      try {
        await fetch(`${API_BASE_URL}/api/consultation/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room_id: activeRoom,
            role: currentRole,
          }),
        });
      } catch {
        // ignore
      }
    }

    cleanupCall();
    setSessionState('ended');
  };

  // Reset to Lobby
  const handleResetToLobby = () => {
    cleanupCall();
    const newRoom = `RECOVERAI-${Math.floor(100000 + Math.random() * 900000)}`;
    setRoomId(newRoom);
    setInputRoomId('');
    setCallDuration(0);
    setSessionState('lobby');
    setConnectionStatus('disconnected');
    setPermissionError(null);
    setErrorMessage(null);
    setAudioAutoplayBlocked(false);
  };

  // Attach local video stream when video element mounts in call or waiting state
  useEffect(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
  }, [sessionState, cameraEnabled, layoutMode]);

  // Clean up on component unmount and page leave / refresh
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (sessionState === 'in_call' || sessionState === 'waiting') {
        const activeRoom = roomId || inputRoomId;
        if (activeRoom && typeof navigator !== 'undefined' && navigator.sendBeacon) {
          navigator.sendBeacon(
            `${API_BASE_URL}/api/consultation/leave`,
            new Blob([JSON.stringify({ room_id: activeRoom, role: currentRole })], { type: 'application/json' })
          );
        }
        cleanupCall();
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
      cleanupCall();
    };
  }, [sessionState, roomId, inputRoomId, currentRole, cleanupCall]);

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fadeIn pb-16 px-2 sm:px-4">
      
      {/* HEADER CARD */}
      <div className="bg-gradient-to-r from-slate-900 via-teal-950 to-slate-900 p-5 sm:p-7 rounded-3xl text-white shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-5 border border-slate-800">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-3 py-1 bg-teal-500/20 text-teal-300 border border-teal-500/30 rounded-full text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Real-Time WebRTC Telehealth</span>
            </span>
            <span className="px-3 py-1 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full text-xs font-bold flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5" />
              <span>Zero Video Recording</span>
            </span>
            {hasTurnRelay ? (
              <span className="px-2.5 py-0.5 bg-blue-500/20 text-blue-300 border border-blue-500/30 rounded-full text-[11px] font-semibold flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 text-blue-400" />
                <span>TURN Active</span>
              </span>
            ) : (
              <span className="px-2.5 py-0.5 bg-slate-700/60 text-slate-300 rounded-full text-[11px] font-medium flex items-center gap-1" title={iceNotice}>
                <Info className="w-3 h-3 text-slate-400" />
                <span>STUN Relay</span>
              </span>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-2.5">
            <span>👨‍⚕️ Doctor Video Consultation</span>
            <span className="text-xs font-bold text-teal-400 bg-teal-900/60 px-2.5 py-0.5 rounded-full uppercase border border-teal-500/30">
              {currentRole === 'doctor' ? 'Doctor Desk' : 'Patient View'}
            </span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
            Direct, encrypted, peer-to-peer 1-to-1 video follow-up between patient and doctor. 
            All streams flow purely in memory with zero cloud recording, keeping your medical privacy 100% secure.
          </p>
        </div>

        {sessionState === 'in_call' && (
          <div className="flex items-center gap-3 bg-slate-800/90 px-4 py-2.5 rounded-2xl border border-slate-700 shrink-0">
            <Radio className="w-4 h-4 text-emerald-400 animate-pulse" />
            <div className="text-right">
              <div className="text-[10px] text-slate-400 uppercase font-bold">Consultation Time</div>
              <div className="text-sm font-mono font-black text-white">{formatDuration(callDuration)}</div>
            </div>
          </div>
        )}
      </div>

      {/* AUTOPLAY UNLOCK NOTIFICATION (MOBILE SAFARI / CHROME) */}
      {audioAutoplayBlocked && sessionState === 'in_call' && (
        <div className="p-3.5 bg-amber-50 border border-amber-300 text-amber-900 rounded-2xl flex items-center justify-between gap-3 text-xs font-semibold animate-bounce shadow-md">
          <div className="flex items-center gap-2">
            <VolumeX className="w-5 h-5 text-amber-600 shrink-0" />
            <span>Audio autoplay is blocked by your browser. Tap here to unmute and enable audio.</span>
          </div>
          <button
            onClick={handleUnlockAudio}
            className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl text-xs uppercase cursor-pointer"
          >
            Enable Audio
          </button>
        </div>
      )}

      {/* ERROR / PERMISSION BANNER */}
      {(permissionError || errorMessage) && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl flex items-start justify-between gap-3 text-xs font-semibold animate-fadeIn shadow-sm">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-rose-900 mb-0.5">Consultation Notice</div>
              <div className="leading-relaxed">{permissionError || errorMessage}</div>
            </div>
          </div>
          <button
            onClick={() => {
              setPermissionError(null);
              setErrorMessage(null);
            }}
            className="text-rose-600 hover:text-rose-950 font-bold p-1 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 1. LOBBY / SETUP SCREEN */}
      {/* ========================================================================= */}
      {sessionState === 'lobby' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          
          {/* Left 7 Cols: Quick Start / Create Session */}
          <div className="lg:col-span-7 bg-white rounded-3xl p-6 sm:p-8 border border-slate-200 shadow-xs space-y-6">
            <div>
              <div className="text-[11px] font-bold text-teal-600 uppercase tracking-wider mb-1">
                {currentRole === 'doctor' ? 'Clinical Telehealth Desk' : 'Patient Recovery Portal'}
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                {currentRole === 'doctor' ? 'Start Patient Consultation' : 'Connect with Your Doctor'}
              </h2>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Connect directly for post-operative recovery reviews, wound assessments, range-of-motion guidance, or prescription updates.
              </p>
            </div>

            {/* Room ID Display Box */}
            <div className="p-4 sm:p-5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                Your Consultation Room ID
              </span>
              <div className="flex items-center justify-between gap-3">
                <div className="font-mono text-base sm:text-lg font-black text-slate-900 tracking-wider">
                  {roomId}
                </div>
                <button
                  onClick={handleCopyRoomId}
                  className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                  title="Copy Room ID"
                >
                  {copiedRoomId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
                  <span>{copiedRoomId ? 'Copied!' : 'Copy ID'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Share this Room ID with the other participant so they can enter the consultation.
              </p>
            </div>

            {/* Participant Name Input */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">Your Display Name</label>
              <input
                type="text"
                value={participantName}
                onChange={(e) => setParticipantName(e.target.value)}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 focus:outline-teal-500"
                placeholder="Enter your name..."
              />
            </div>

            {/* Action Buttons */}
            <div className="pt-2 flex flex-col sm:flex-row gap-3">
              <button
                onClick={handleStartPatientConsultation}
                className="flex-1 py-3.5 bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs uppercase tracking-wider rounded-2xl transition-all shadow-md shadow-teal-600/20 flex items-center justify-center gap-2 cursor-pointer active:scale-98"
              >
                <Video className="w-4 h-4" />
                <span>{currentRole === 'doctor' ? 'Host Consultation Session' : 'Start Doctor Video Call'}</span>
              </button>
            </div>
          </div>

          {/* Right 5 Cols: Join Existing Room & Privacy Info */}
          <div className="lg:col-span-5 space-y-6">
            
            {/* Join by ID Box */}
            <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
              <div className="flex items-center gap-2 text-slate-900 font-extrabold text-sm">
                <Stethoscope className="w-4 h-4 text-teal-600" />
                <span>Join with Consultation ID</span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                If the {currentRole === 'doctor' ? 'patient' : 'doctor'} has already created a Consultation Room, enter their Room ID below to join.
              </p>

              <div className="space-y-2.5">
                <input
                  type="text"
                  value={inputRoomId}
                  onChange={(e) => setInputRoomId(e.target.value.toUpperCase())}
                  placeholder="e.g. RECOVERAI-123456"
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-900 uppercase focus:outline-teal-500"
                />

                <button
                  onClick={handleJoinDoctorConsultation}
                  disabled={!inputRoomId.trim()}
                  className="w-full py-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-extrabold text-xs uppercase tracking-wider rounded-xl transition-all shadow-xs flex items-center justify-center gap-2 cursor-pointer active:scale-98"
                >
                  <span>Join Consultation</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Privacy & Safety Guarantee */}
            <div className="p-5 bg-gradient-to-br from-teal-50 to-emerald-50 border border-teal-200 rounded-3xl space-y-2.5 shadow-xs">
              <div className="flex items-center gap-2 text-teal-900 font-bold text-xs">
                <ShieldCheck className="w-4 h-4 text-teal-600" />
                <span>Zero-Storage Medical Privacy Guarantee</span>
              </div>
              <ul className="text-[11px] text-teal-800 space-y-1.5 leading-relaxed list-disc list-inside">
                <li>Strictly real-time WebRTC peer-to-peer media streaming.</li>
                <li>0 bytes of audio, video, or consultation frames saved to server.</li>
                <li>Camera and microphone are only accessed upon your explicit approval.</li>
                <li>Completely independent from AI Camera Guard monitoring.</li>
              </ul>
            </div>

          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. PERMISSION CHECK SCREEN */}
      {/* ========================================================================= */}
      {sessionState === 'permission_check' && (
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-200 shadow-xs max-w-xl mx-auto text-center space-y-6 animate-fadeIn">
          <div className="w-14 h-14 bg-teal-50 text-teal-600 rounded-2xl flex items-center justify-center mx-auto border border-teal-200">
            <Video className="w-7 h-7" />
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-black text-slate-900">Camera & Microphone Access Required</h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              To start your 1-to-1 video consultation, please allow your browser permission to access your camera and microphone.
            </p>
          </div>

          <div className="p-4 bg-slate-50 rounded-2xl text-xs text-slate-600 space-y-2.5 text-left border border-slate-100">
            <div className="flex items-center justify-between">
              <span className="font-semibold">Camera Access</span>
              <span className={`font-bold ${hasCameraPermission ? 'text-emerald-600' : 'text-amber-600'}`}>
                {hasCameraPermission ? 'Granted ✓' : 'Pending Request'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-semibold">Microphone Access</span>
              <span className={`font-bold ${hasMicPermission ? 'text-emerald-600' : 'text-amber-600'}`}>
                {hasMicPermission ? 'Granted ✓' : 'Pending Request'}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              onClick={handleResetToLobby}
              className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={currentRole === 'patient' ? handleStartPatientConsultation : handleJoinDoctorConsultation}
              className="px-6 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-extrabold rounded-xl text-xs uppercase tracking-wider transition-all shadow-md cursor-pointer"
            >
              Grant Permissions & Proceed
            </button>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 3. WAITING FOR PEER TO JOIN SCREEN */}
      {/* ========================================================================= */}
      {sessionState === 'waiting' && (
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-200 shadow-xs max-w-2xl mx-auto space-y-6 text-center animate-fadeIn">
          
          <div className="w-16 h-16 bg-teal-50 border border-teal-200 rounded-3xl flex items-center justify-center mx-auto text-teal-600">
            <RefreshCw className="w-8 h-8 animate-spin text-teal-600" />
          </div>

          <div className="space-y-2">
            <span className="text-xs font-bold text-teal-600 uppercase tracking-wider">
              Consultation Room Active
            </span>
            <h2 className="text-2xl font-black text-slate-900">
              Waiting for {currentRole === 'patient' ? 'Doctor' : 'Patient'} to join...
            </h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              Share your Room ID with your {currentRole === 'patient' ? 'doctor' : 'patient'}. As soon as they enter the code, the video call connects automatically.
            </p>
          </div>

          {/* Room ID Banner */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl max-w-sm mx-auto flex items-center justify-between gap-3 shadow-xs">
            <div className="text-left">
              <span className="text-[10px] text-slate-400 font-bold uppercase block">Room ID</span>
              <span className="font-mono text-base font-black text-slate-900">{roomId}</span>
            </div>
            <button
              onClick={handleCopyRoomId}
              className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
            >
              {copiedRoomId ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedRoomId ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          {/* Local Camera Self-Preview in Waiting Room */}
          <div className="relative w-64 h-44 mx-auto rounded-2xl overflow-hidden bg-slate-950 border border-slate-200 shadow-md">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${!cameraEnabled ? 'hidden' : ''}`}
            />
            {!cameraEnabled && (
              <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 text-xs bg-slate-900">
                <VideoOff className="w-8 h-8 mb-1 opacity-50" />
                <span>Camera Off</span>
              </div>
            )}
            <div className="absolute bottom-2 left-2 px-2 py-0.5 bg-slate-900/80 backdrop-blur-xs text-white text-[10px] font-bold rounded-md">
              Self Preview ({participantName})
            </div>

            {/* Mobile Switch Camera Button in Preview */}
            {hasMultipleCameras && (
              <button
                onClick={handleSwitchCamera}
                disabled={isSwitchingCamera}
                className="absolute top-2 right-2 p-1.5 bg-slate-900/80 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition-all cursor-pointer"
                title="Switch Camera (Front/Back)"
              >
                <SwitchCamera className={`w-3.5 h-3.5 ${isSwitchingCamera ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>

          {/* Waiting Controls */}
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              onClick={toggleMicrophone}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                micEnabled ? 'bg-slate-100 hover:bg-slate-200 text-slate-700' : 'bg-rose-50 text-rose-700 border border-rose-200'
              }`}
            >
              {micEnabled ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
              <span>{micEnabled ? 'Mic ON' : 'Muted'}</span>
            </button>

            <button
              onClick={toggleCamera}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                cameraEnabled ? 'bg-slate-100 hover:bg-slate-200 text-slate-700' : 'bg-rose-50 text-rose-700 border border-rose-200'
              }`}
            >
              {cameraEnabled ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5" />}
              <span>{cameraEnabled ? 'Camera ON' : 'Camera OFF'}</span>
            </button>

            <button
              onClick={handleEndCall}
              className="px-5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-xl text-xs transition-colors cursor-pointer"
            >
              Cancel Session
            </button>
          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* 4. ACTIVE VIDEO CONFERENCE VIEW (IN_CALL) */}
      {/* ========================================================================= */}
      {sessionState === 'in_call' && (
        <div className="space-y-4 animate-fadeIn">
          
          {/* Top Consultation Status Bar */}
          <div className="bg-white px-4 sm:px-5 py-3 rounded-2xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <span className={`w-3 h-3 rounded-full ${
                  connectionStatus === 'connected' ? 'bg-emerald-500 animate-pulse' :
                  connectionStatus === 'connecting' ? 'bg-amber-500 animate-ping' :
                  connectionStatus === 'reconnecting' ? 'bg-orange-500 animate-pulse' : 'bg-rose-500'
                }`} />
                <span className="text-xs font-extrabold text-slate-900 capitalize">
                  {connectionStatus === 'connected' ? 'Secure P2P Connected 🟢' :
                   connectionStatus === 'connecting' ? 'Connecting WebRTC 🟡' :
                   connectionStatus === 'reconnecting' ? 'Reconnecting 🟠' : 'Connection Failed 🔴'}
                </span>
              </div>
              <span className="text-slate-300 hidden sm:inline">|</span>
              <span className="text-xs font-mono font-bold text-slate-600 hidden sm:inline">Room: {roomId}</span>
            </div>

            <div className="flex items-center gap-2">
              {/* Layout Switcher: Zoom Stage vs Side-by-Side Grid */}
              <button
                onClick={() => setLayoutMode(layoutMode === 'stage' ? 'grid' : 'stage')}
                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-semibold text-slate-700 flex items-center gap-1 cursor-pointer transition-colors"
                title={layoutMode === 'stage' ? 'Switch to Split Grid View' : 'Switch to Stage View'}
              >
                {layoutMode === 'stage' ? <LayoutGrid className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{layoutMode === 'stage' ? 'Grid View' : 'Stage View'}</span>
              </button>

              <button
                onClick={handleCopyRoomId}
                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-semibold text-slate-700 flex items-center gap-1 cursor-pointer transition-colors"
                title="Copy Room ID"
              >
                {copiedRoomId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedRoomId ? 'Copied' : 'Share ID'}</span>
              </button>

              <div className="text-xs font-bold text-slate-700 flex items-center gap-1 pl-1">
                <Clock className="w-3.5 h-3.5 text-teal-600" />
                <span className="font-mono">{formatDuration(callDuration)}</span>
              </div>
            </div>
          </div>

          {/* Connection Recovery Banner if Disconnected/Failed */}
          {connectionStatus === 'failed' && (
            <div className="p-3 bg-rose-50 border border-rose-300 rounded-2xl flex items-center justify-between gap-3 text-xs font-semibold text-rose-900">
              <span>WebRTC connection was interrupted. Check your network or retry.</span>
              <button
                onClick={handleRetryConnection}
                className="px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold cursor-pointer transition-colors"
              >
                Retry Connection
              </button>
            </div>
          )}

          {/* ========================================================================= */}
          {/* STAGE MODE (ZOOM-STYLE 1-TO-1: REMOTE LARGE STAGE + FLOATING PIP) */}
          {/* ========================================================================= */}
          {layoutMode === 'stage' && (
            <div className="relative bg-slate-950 rounded-3xl overflow-hidden aspect-[4/3] sm:aspect-video border border-slate-800 shadow-2xl flex flex-col justify-between p-4 min-h-[380px] sm:min-h-[480px]">
              
              {/* REMOTE STREAM (MAIN STAGE) */}
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                className="absolute inset-0 w-full h-full object-cover"
              />

              {/* Waiting / Reconnecting Overlay on Remote Stage */}
              {connectionStatus !== 'connected' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-300 bg-slate-950/85 z-10 space-y-3 p-6 text-center">
                  <RefreshCw className="w-10 h-10 animate-spin text-teal-400" />
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-white">
                      Connecting with {peerName || (currentRole === 'doctor' ? 'Patient' : 'Dr. Vikramaditya Rao')}...
                    </div>
                    <div className="text-xs text-slate-400 max-w-sm">
                      Establishing direct peer-to-peer WebRTC stream. Video will start as soon as peer media handshake completes.
                    </div>
                  </div>
                </div>
              )}

              {/* Top Remote Badge */}
              <div className="relative z-20 flex items-center justify-between">
                <div className="flex items-center gap-2 px-3.5 py-1.5 bg-slate-900/80 backdrop-blur-md rounded-2xl text-white text-xs font-bold border border-white/10 shadow-md">
                  {currentRole === 'doctor' ? (
                    <User className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Stethoscope className="w-4 h-4 text-teal-400" />
                  )}
                  <span>{peerName || (currentRole === 'doctor' ? 'Patient' : 'Dr. Vikramaditya Rao')}</span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 bg-black/60 backdrop-blur-md rounded-xl text-[11px] font-mono text-white/80 border border-white/10">
                    {currentRole === 'doctor' ? 'Patient Feed' : 'Doctor Feed'}
                  </span>
                </div>
              </div>

              {/* FLOATING LOCAL PREVIEW (PICTURE-IN-PICTURE) */}
              <div className="absolute bottom-4 right-4 z-30 w-32 h-24 sm:w-48 sm:h-36 rounded-2xl overflow-hidden bg-slate-900 border-2 border-teal-500/60 shadow-2xl transition-all">
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover ${!cameraEnabled ? 'hidden' : ''}`}
                />
                {!cameraEnabled && (
                  <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 bg-slate-900 text-[10px]">
                    <VideoOff className="w-5 h-5 mb-1 text-slate-500" />
                    <span>Camera Off</span>
                  </div>
                )}
                <div className="absolute bottom-1.5 left-1.5 px-2 py-0.5 bg-slate-900/85 backdrop-blur-xs text-white text-[10px] font-bold rounded-md flex items-center gap-1">
                  <span>{participantName} (You)</span>
                  {!micEnabled && <MicOff className="w-2.5 h-2.5 text-rose-400" />}
                </div>

                {hasMultipleCameras && (
                  <button
                    onClick={handleSwitchCamera}
                    disabled={isSwitchingCamera}
                    className="absolute top-1.5 right-1.5 p-1 bg-slate-900/80 hover:bg-slate-800 text-white rounded-md text-[10px] font-bold cursor-pointer"
                    title="Switch Camera (Front/Back)"
                  >
                    <SwitchCamera className={`w-3 h-3 ${isSwitchingCamera ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>

            </div>
          )}

          {/* ========================================================================= */}
          {/* GRID MODE (SIDE-BY-SIDE TILES) */}
          {/* ========================================================================= */}
          {layoutMode === 'grid' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              
              {/* TILE 1: DOCTOR TILE */}
              <div className="relative bg-slate-950 rounded-3xl overflow-hidden aspect-video border border-slate-800 shadow-lg flex flex-col justify-between p-4">
                {currentRole === 'doctor' ? (
                  <>
                    <video
                      ref={localVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className={`absolute inset-0 w-full h-full object-cover ${!cameraEnabled ? 'hidden' : ''}`}
                    />
                    {!cameraEnabled && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 bg-slate-900">
                        <div className="w-14 h-14 bg-slate-800 rounded-full flex items-center justify-center mb-2 text-teal-400 font-black text-lg">
                          DR
                        </div>
                        <span className="text-xs font-bold">Camera Off</span>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <video
                      ref={remoteVideoRef}
                      autoPlay
                      playsInline
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                    {connectionStatus !== 'connected' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 bg-slate-900/90 z-10 space-y-2">
                        <RefreshCw className="w-8 h-8 animate-spin text-teal-400" />
                        <span className="text-xs font-bold">Connecting Doctor Stream...</span>
                      </div>
                    )}
                  </>
                )}

                <div className="relative z-20 flex items-center justify-between">
                  <div className="flex items-center gap-2 px-3 py-1 bg-slate-900/80 backdrop-blur-md rounded-xl text-white text-xs font-bold border border-white/10">
                    <Stethoscope className="w-3.5 h-3.5 text-teal-400" />
                    <span>{currentRole === 'doctor' ? `${participantName} (You)` : peerName || 'Dr. Vikramaditya Rao'}</span>
                  </div>
                  {currentRole === 'doctor' && !micEnabled && (
                    <div className="px-2.5 py-1 bg-rose-600/90 text-white text-[11px] font-bold rounded-xl flex items-center gap-1">
                      <MicOff className="w-3 h-3" />
                      <span>Muted</span>
                    </div>
                  )}
                </div>

                <div className="relative z-20 flex items-center justify-between text-[11px] text-white/80">
                  <span className="px-2 py-0.5 bg-black/60 backdrop-blur-xs rounded-md">Doctor View</span>
                  <span className="px-2 py-0.5 bg-teal-500/30 text-teal-300 font-mono rounded-md">Live Stream</span>
                </div>
              </div>

              {/* TILE 2: PATIENT TILE */}
              <div className="relative bg-slate-950 rounded-3xl overflow-hidden aspect-video border border-slate-800 shadow-lg flex flex-col justify-between p-4">
                {currentRole === 'patient' ? (
                  <>
                    <video
                      ref={localVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className={`absolute inset-0 w-full h-full object-cover ${!cameraEnabled ? 'hidden' : ''}`}
                    />
                    {!cameraEnabled && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 bg-slate-900">
                        <div className="w-14 h-14 bg-slate-800 rounded-full flex items-center justify-center mb-2 text-emerald-400 font-black text-lg">
                          PT
                        </div>
                        <span className="text-xs font-bold">Camera Off</span>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <video
                      ref={remoteVideoRef}
                      autoPlay
                      playsInline
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                    {connectionStatus !== 'connected' && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 bg-slate-900/90 z-10 space-y-2">
                        <RefreshCw className="w-8 h-8 animate-spin text-emerald-400" />
                        <span className="text-xs font-bold">Connecting Patient Stream...</span>
                      </div>
                    )}
                  </>
                )}

                <div className="relative z-20 flex items-center justify-between">
                  <div className="flex items-center gap-2 px-3 py-1 bg-slate-900/80 backdrop-blur-md rounded-xl text-white text-xs font-bold border border-white/10">
                    <User className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{currentRole === 'patient' ? `${participantName} (You)` : peerName || currentPatient?.name || 'Patient'}</span>
                  </div>
                  {currentRole === 'patient' && !micEnabled && (
                    <div className="px-2.5 py-1 bg-rose-600/90 text-white text-[11px] font-bold rounded-xl flex items-center gap-1">
                      <MicOff className="w-3 h-3" />
                      <span>Muted</span>
                    </div>
                  )}
                </div>

                <div className="relative z-20 flex items-center justify-between text-[11px] text-white/80">
                  <span className="px-2 py-0.5 bg-black/60 backdrop-blur-xs rounded-md">Patient View</span>
                  <span className="px-2 py-0.5 bg-emerald-500/30 text-emerald-300 font-mono rounded-md">Live Stream</span>
                </div>
              </div>

            </div>
          )}

          {/* CALL CONTROLS BAR */}
          <div className="bg-slate-900 text-white p-3.5 sm:p-4 rounded-3xl shadow-xl flex flex-wrap items-center justify-between gap-3 border border-slate-800">
            
            {/* Left: Device Status */}
            <div className="hidden md:flex items-center gap-3">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-300">
                <span>Mic:</span>
                <span className={micEnabled ? 'text-emerald-400 font-extrabold' : 'text-rose-400 font-extrabold'}>
                  {micEnabled ? 'ON' : 'MUTED'}
                </span>
              </div>
              <span className="text-slate-700">|</span>
              <div className="flex items-center gap-2 text-xs font-bold text-slate-300">
                <span>Camera:</span>
                <span className={cameraEnabled ? 'text-emerald-400 font-extrabold' : 'text-rose-400 font-extrabold'}>
                  {cameraEnabled ? 'ON' : 'OFF'}
                </span>
              </div>
            </div>

            {/* Center Controls: Mic, Camera, Switch Camera, End Call */}
            <div className="flex items-center gap-2 sm:gap-3 mx-auto sm:mx-0">
              
              {/* Mic Toggle Button */}
              <button
                onClick={toggleMicrophone}
                className={`flex items-center gap-1.5 px-3.5 sm:px-4 py-2.5 rounded-2xl text-xs font-extrabold transition-all cursor-pointer ${
                  micEnabled
                    ? 'bg-slate-800 hover:bg-slate-700 text-white border border-slate-700'
                    : 'bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-600/30'
                }`}
                title={micEnabled ? 'Mute Microphone' : 'Unmute Microphone'}
              >
                {micEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                <span>{micEnabled ? 'Mute' : 'Unmute'}</span>
              </button>

              {/* Camera Toggle Button */}
              <button
                onClick={toggleCamera}
                className={`flex items-center gap-1.5 px-3.5 sm:px-4 py-2.5 rounded-2xl text-xs font-extrabold transition-all cursor-pointer ${
                  cameraEnabled
                    ? 'bg-slate-800 hover:bg-slate-700 text-white border border-slate-700'
                    : 'bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-600/30'
                }`}
                title={cameraEnabled ? 'Turn Camera Off' : 'Turn Camera On'}
              >
                {cameraEnabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                <span>{cameraEnabled ? 'Camera ON' : 'Camera OFF'}</span>
              </button>

              {/* Switch Camera Button (Mobile / multi-camera devices) */}
              {hasMultipleCameras && (
                <button
                  onClick={handleSwitchCamera}
                  disabled={isSwitchingCamera}
                  className="flex items-center gap-1.5 px-3.5 sm:px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 rounded-2xl text-xs font-extrabold transition-all cursor-pointer"
                  title="Switch Front / Back Camera"
                >
                  <SwitchCamera className={`w-4 h-4 ${isSwitchingCamera ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">Switch Camera</span>
                </button>
              )}

              {/* End Call Button */}
              <button
                onClick={handleEndCall}
                className="flex items-center gap-1.5 px-4 sm:px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-black text-xs uppercase tracking-wider rounded-2xl transition-all shadow-lg shadow-rose-600/30 active:scale-95 cursor-pointer"
                title="End Consultation"
              >
                <PhoneOff className="w-4 h-4" />
                <span>End Call</span>
              </button>

            </div>

            {/* Right: Zero Recording Badge */}
            <div className="hidden lg:flex items-center gap-1.5 text-[11px] text-teal-400 font-bold bg-teal-950/80 px-3 py-1.5 rounded-xl border border-teal-800/60">
              <ShieldCheck className="w-3.5 h-3.5 text-teal-400" />
              <span>Zero Video Recorded</span>
            </div>

          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* 5. CALL ENDED SUMMARY SCREEN */}
      {/* ========================================================================= */}
      {sessionState === 'ended' && (
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-200 shadow-xs max-w-lg mx-auto text-center space-y-6 animate-fadeIn">
          
          <div className="w-16 h-16 bg-teal-50 rounded-3xl flex items-center justify-center mx-auto text-teal-600 border border-teal-200">
            <Check className="w-8 h-8 text-teal-600" />
          </div>

          <div className="space-y-2">
            <h2 className="text-2xl font-black text-slate-900">Consultation Completed</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              The video session has ended and all camera and microphone hardware resources have been released safely.
            </p>
          </div>

          <div className="p-4 bg-slate-50 rounded-2xl text-xs text-slate-600 space-y-2.5 text-left border border-slate-100">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Total Call Duration:</span>
              <span className="font-mono font-bold text-slate-900">{formatDuration(callDuration)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Consultation ID:</span>
              <span className="font-mono font-bold text-slate-900">{roomId}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Cloud Media Storage:</span>
              <span className="font-bold text-emerald-600">0 MB Stored (100% Privacy)</span>
            </div>
          </div>

          <div className="pt-2">
            <button
              onClick={handleResetToLobby}
              className="px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs uppercase tracking-wider rounded-2xl transition-all shadow-md cursor-pointer"
            >
              Start Another Consultation
            </button>
          </div>

        </div>
      )}

    </div>
  );
};

export default DoctorConsultationPage;
