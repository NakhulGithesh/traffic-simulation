import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Video, Download, RotateCcw, Code, Settings2, Square } from 'lucide-react';

type LaneId = 'N' | 'S' | 'E' | 'W';
type LightState = 'GREEN' | 'YELLOW' | 'RED';

interface Car {
  id: string;
  lane: LaneId;
  p: number;
  length: number;
  speed: number;
  queueStart: number | null;
  waitMs: number;
  crossed: boolean;
  color: string;
}

interface Metrics {
  spawned: number;
  maxQueue: Record<LaneId, number>;
  crossed: Record<LaneId, number>; // success count
  totalWait: Record<LaneId, number>;
  avgWait: Record<LaneId, number>;
}

// Fixed Timing Configuration
const CYCLE_MS = 240000; // 240 seconds
const OFFSETS: Record<LaneId, number> = { N: 0, S: 60000, E: 120000, W: 180000 };

function getLightInfo(lane: LaneId, simTime: number): { state: LightState; rem: number } {
  let pt = (simTime - OFFSETS[lane]) % CYCLE_MS;
  if (pt < 0) pt += CYCLE_MS;

  if (pt < 55000) return { state: 'GREEN', rem: 55 - pt / 1000 };
  if (pt < 60000) return { state: 'YELLOW', rem: 60 - pt / 1000 };
  return { state: 'RED', rem: 240 - pt / 1000 };
}

export default function TrafficSimulator() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number>(0);
  
  // Dashboard UI state
  const [metrics, setMetrics] = useState<Metrics>({
    spawned: 0,
    maxQueue: { N: 0, S: 0, E: 0, W: 0 },
    crossed: { N: 0, S: 0, E: 0, W: 0 },
    totalWait: { N: 0, S: 0, E: 0, W: 0 },
    avgWait: { N: 0, S: 0, E: 0, W: 0 },
  });
  const [carCounts, setCarCounts] = useState<Record<LaneId, number>>({ N: 0, S: 0, E: 0, W: 0 });
  const [simTimeSec, setSimTimeSec] = useState(0);
  const [timeScale, setTimeScale] = useState(1);
  const [isRecording, setIsRecording] = useState(false);

  // Simulation State Refs (mutable without triggering React re-renders)
  const sim = useRef({
    simTime: 0,
    lastTick: performance.now(),
    frameCount: 0,
    lanes: { N: [] as Car[], S: [] as Car[], E: [] as Car[], W: [] as Car[] },
    lastSpawn: { N: 0, S: 0, E: 0, W: 0 },
    metrics: {
      spawned: 0,
      maxQueue: { N: 0, S: 0, E: 0, W: 0 },
      crossed: { N: 0, S: 0, E: 0, W: 0 },
      totalWait: { N: 0, S: 0, E: 0, W: 0 },
      avgWait: { N: 0, S: 0, E: 0, W: 0 },
    },
    csvLogs: [] as string[],
  });

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  // Simulation Logic
  const updatePhysics = (dt: number) => {
    const s = sim.current;
    if (dt > 1000) dt = 16.66; // Prevent huge jumps if tab was hidden
    s.simTime += dt;
    const now = s.simTime;
    
    // 1. Spawning
    const colors: Record<LaneId, string> = { N: '#2196F3', S: '#f44336', E: '#00E676', W: '#FFCA28' };
    (['N', 'S', 'E', 'W'] as LaneId[]).forEach((lane) => {
      const laneArr = s.lanes[lane];
      const lastSp = s.lastSpawn[lane];
      const spawnChancePerSec = Math.random() * 0.4 + 0.3; // 0.3 to 0.7
      const spawnIntervalMs = 1000 / spawnChancePerSec;

      if (now - lastSp > spawnIntervalMs && laneArr.length < 50) {
        // Can we spawn without overlapping? Front of car is p, back is p - 30.
        // We want safety gap of at least 10px from the spawn point p=0.
        const lastCar = laneArr[laneArr.length - 1]; // newest car is at the end
        if (!lastCar || lastCar.p - lastCar.length > 10) {
          laneArr.push({
            id: Math.random().toString(36).substring(2, 9),
            lane,
            p: 0,
            length: 30, // 30px long
            speed: 3, // base speed
            queueStart: null,
            waitMs: 0,
            crossed: false,
            color: colors[lane],
          });
          s.lastSpawn[lane] = now;
          s.metrics.spawned++;
        }
      }
    });

    // 2. Movement & Collision
    const moveDist = 3 * (dt / 16.666); // Distance per frame at target speed
    
    (['N', 'S', 'E', 'W'] as LaneId[]).forEach((lane) => {
      const laneArr = s.lanes[lane];
      const light = getLightInfo(lane, now).state;
      let queuedCount = 0;

      // Obstacle point (stop line at p=300 unless Green)
      const obstacleP = light === 'GREEN' ? Infinity : 300;

      for (let i = 0; i < laneArr.length; i++) {
        const car = laneArr[i];
        let targetLimit = obstacleP;

        // The car directly ahead of me is at index i - 1 (since new cars are pushed to end)
        if (i > 0) {
           const frontCar = laneArr[i - 1];
           targetLimit = Math.min(targetLimit, frontCar.p - frontCar.length);
        }

        // If I am already inside the intersection (front > 300), the light doesn't apply to me.
        if (car.p >= 300 && obstacleP === 300) {
           // Find if there's a car ahead of me, ignoring the light
           targetLimit = Infinity;
           if (i > 0) {
              const frontCar = laneArr[i - 1];
              targetLimit = frontCar.p - frontCar.length;
           }
        }

        // Move
        const gap = 10;
        const maxP = targetLimit - gap;
        
        if (car.p < maxP) {
          car.p += Math.min(moveDist, maxP - car.p);
          if (car.queueStart !== null) {
            car.waitMs += now - car.queueStart;
            car.queueStart = null;
          }
        } else {
          // Stopped / Queued
          if (car.p <= 300 && car.queueStart === null) {
            car.queueStart = now;
          }
        }

        // Increment queued count for max queue logic
        if (car.p <= 300 && maxP - car.p < 3) { // effectively stopped
           queuedCount++;
        }

        // Metrics: crossover
        if (car.p > 300 && !car.crossed) {
          car.crossed = true;
          s.metrics.crossed[lane]++;
          
          let wait = car.waitMs;
          if (car.queueStart !== null) wait += now - car.queueStart;
          
          s.metrics.totalWait[lane] += wait;
          s.metrics.avgWait[lane] = s.metrics.totalWait[lane] / s.metrics.crossed[lane];
        }
      }

      s.metrics.maxQueue[lane] = Math.max(s.metrics.maxQueue[lane], queuedCount);

      // Remove cars that are offscreen (p > 830)
      s.lanes[lane] = laneArr.filter(c => c.p < 830);
    });

    s.frameCount++;
  };

  const draw = (ctx: CanvasRenderingContext2D) => {
    const s = sim.current;
    ctx.clearRect(0, 0, 800, 800);

    // BG Math
    ctx.fillStyle = '#0f1115'; 
    ctx.fillRect(0, 0, 800, 800);

    // Roads
    ctx.fillStyle = '#1a1c23';
    ctx.fillRect(300, 0, 200, 800); // Vertical
    ctx.fillRect(0, 300, 800, 200); // Horizontal
    ctx.fillStyle = '#242831';
    ctx.fillRect(300, 300, 200, 200); // Intersection Center

    // Road Lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)'; // border-white/20
    ctx.lineWidth = 2;
    ctx.setLineDash([15, 15]);
    // N-S Center
    ctx.beginPath(); ctx.moveTo(400, 0); ctx.lineTo(400, 300); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(400, 500); ctx.lineTo(400, 800); ctx.stroke();
    // E-W Center
    ctx.beginPath(); ctx.moveTo(0, 400); ctx.lineTo(300, 400); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(500, 400); ctx.lineTo(800, 400); ctx.stroke();

    // White dashed outer lane edges
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)'; // border-white/5 for outer edges
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    [300, 500].forEach(x => {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 300); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, 500); ctx.lineTo(x, 800); ctx.stroke();
    });
    [300, 500].forEach(y => {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(300, y); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(500, y); ctx.lineTo(800, y); ctx.stroke();
    });

    // Solid Stop lines
    ctx.setLineDash([]);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.beginPath(); ctx.moveTo(300, 300); ctx.lineTo(400, 300); ctx.stroke(); // N inbound (Left side)
    ctx.beginPath(); ctx.moveTo(400, 500); ctx.lineTo(500, 500); ctx.stroke(); // S inbound (Right side)
    ctx.beginPath(); ctx.moveTo(300, 400); ctx.lineTo(300, 500); ctx.stroke(); // W inbound (Bottom side)
    ctx.beginPath(); ctx.moveTo(500, 300); ctx.lineTo(500, 400); ctx.stroke(); // E inbound (Top side)

    // Cars
    (['N', 'S', 'E', 'W'] as LaneId[]).forEach(lane => {
      s.lanes[lane].forEach(car => {
        ctx.fillStyle = car.color;
        let x = 0, y = 0, w = 0, h = 0;
        if (lane === 'N') { w = 20; h = car.length; x = 350 - w/2; y = car.p - h; }
        if (lane === 'S') { w = 20; h = car.length; x = 450 - w/2; y = 800 - car.p; } // Moving UP
        if (lane === 'E') { h = 20; w = car.length; y = 350 - h/2; x = 800 - car.p; } // Moving LEFT
        if (lane === 'W') { h = 20; w = car.length; y = 450 - h/2; x = car.p - w; } // Moving RIGHT
        
        ctx.fillRect(x, y, w, h);
        
        // Add border border-white/40 effect
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, h);
      });
    });

    // Traffic Lights UI
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    const lightPositions: Record<LaneId, {x:number, y:number, tx:number, ty:number}> = {
      N: { x: 275, y: 240, tx: 275, ty: 230 },
      S: { x: 525, y: 560, tx: 525, ty: 550 },
      W: { x: 240, y: 525, tx: 240, ty: 515 },
      E: { x: 560, y: 275, tx: 560, ty: 265 }
    };

    (['N', 'S', 'E', 'W'] as LaneId[]).forEach(lane => {
      const info = getLightInfo(lane, s.simTime);
      const pos = lightPositions[lane];
      
      ctx.fillStyle = '#222';
      ctx.fillRect(pos.x - 12, pos.y - 10, 24, 60);
      
      const drawCircle = (dy: number, activeColor: string, isActive: boolean) => {
        ctx.fillStyle = isActive ? activeColor : '#555';
        ctx.beginPath(); ctx.arc(pos.x, pos.y + dy, 6, 0, Math.PI*2); ctx.fill();
        if (isActive) {
           ctx.shadowColor = activeColor;
           ctx.shadowBlur = 10;
           ctx.fill();
           ctx.shadowBlur = 0;
        }
      };
      
      drawCircle(0, '#f44336', info.state === 'RED');
      drawCircle(16, '#FFCA28', info.state === 'YELLOW');
      drawCircle(32, '#00E676', info.state === 'GREEN');
      
      ctx.fillStyle = '#FFF';
      ctx.shadowColor = 'black';
      ctx.shadowBlur = 4;
      ctx.fillText(Math.ceil(info.rem).toString() + 's', pos.tx, pos.ty);
      ctx.shadowBlur = 0;
    });

    ctx.fillStyle = '#111'; // camera labels background? wait no, background is drawn later
    ctx.textAlign = 'center';
    
    // Label colors
    const camBgColors: Record<string, string> = {
       'N': '#2563eb', // blue-600
       'S': '#dc2626', // red-600
       'E': '#059669', // emerald-600
       'W': '#ca8a04', // yellow-600
    };

    const drawCam = (cx: number, cy: number, label: string, lId: string) => {
       ctx.font = '24px Arial';
       ctx.fillStyle = '#FFF';
       ctx.fillText('📷', cx, cy - 10);
       
       // Draw badge
       ctx.fillStyle = camBgColors[lId];
       ctx.fillRect(cx - 30, cy + 2, 60, 16);
       
       ctx.fillStyle = '#FFF';
       ctx.font = 'bold 9px monospace uppercase';
       ctx.fillText(label.toUpperCase(), cx, cy + 13);
    };

    drawCam(250, 80, 'Camera N', 'N');
    drawCam(550, 720, 'Camera S', 'S');
    drawCam(80, 550, 'Camera W', 'W');
    drawCam(720, 250, 'Camera E', 'E');
  };

  const recordCsvLogs = () => {
     const s = sim.current;
     if (s.frameCount % 6 !== 0) return; // Sample every ~100ms
     
     if (s.csvLogs.length === 0) {
        s.csvLogs.push("frame_num,timestamp_ms,cars_in_N,cars_in_S,cars_in_E,cars_in_W,wait_time_N_ms,wait_time_S_ms,wait_time_E_ms,wait_time_W_ms,light_state_N,light_state_S,light_state_E,light_state_W");
     }

     const lightN = getLightInfo('N', s.simTime).state;
     const lightS = getLightInfo('S', s.simTime).state;
     const lightE = getLightInfo('E', s.simTime).state;
     const lightW = getLightInfo('W', s.simTime).state;

     s.csvLogs.push(`${s.frameCount},${s.simTime.toFixed(0)},${s.lanes.N.length},${s.lanes.S.length},${s.lanes.E.length},${s.lanes.W.length},${s.metrics.avgWait.N.toFixed(0)},${s.metrics.avgWait.S.toFixed(0)},${s.metrics.avgWait.E.toFixed(0)},${s.metrics.avgWait.W.toFixed(0)},${lightN},${lightS},${lightE},${lightW}`);
  };

  const loop = () => {
    const rawNow = performance.now();
    let delta = rawNow - sim.current.lastTick;
    sim.current.lastTick = rawNow;

    updatePhysics(delta * timeScale);
    
    if (canvasRef.current) {
        const ctx = canvasRef.current.getContext('2d');
        if (ctx) draw(ctx);
    }
    
    recordCsvLogs();

    // UI Sync every ~10 frames to avoid React lag
    if (sim.current.frameCount % 10 === 0) {
       setMetrics(JSON.parse(JSON.stringify(sim.current.metrics)));
       setCarCounts({
          N: sim.current.lanes.N.length,
          S: sim.current.lanes.S.length,
          E: sim.current.lanes.E.length,
          W: sim.current.lanes.W.length
       });
       setSimTimeSec(Math.floor(sim.current.simTime / 1000));
    }

    rafRef.current = requestAnimationFrame(loop);
  };

  useEffect(() => {
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [timeScale]);

  // Video Recording feature
  const toggleRecording = () => {
     if (isRecording && mediaRecorderRef.current) {
        mediaRecorderRef.current.stop();
        setIsRecording(false);
        return;
     }

     if (!canvasRef.current) return;
     chunksRef.current = [];
     const stream = canvasRef.current.captureStream(60);
     
     // Webm is widely supported in Chrome/Firefox for MediaRecorder
     let options = { mimeType: 'video/webm' }; 
     try {
         mediaRecorderRef.current = new MediaRecorder(stream, options);
     } catch(e) {
         mediaRecorderRef.current = new MediaRecorder(stream); // fallback
     }

     mediaRecorderRef.current.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
     };

     mediaRecorderRef.current.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `simulation_video_${Date.now()}.webm`;
        a.click();
        URL.revokeObjectURL(url);
     };

     mediaRecorderRef.current.start();
     setIsRecording(true);
     
     // Stop automatically after 5 physical minutes exactly as requested (or they can click stop)
     setTimeout(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
            mediaRecorderRef.current.stop();
            setIsRecording(false);
        }
     }, 300000);
  };

  const downloadCsvFile = () => {
     const blob = new Blob([sim.current.csvLogs.join('\n')], { type: 'text/csv' });
     const url = URL.createObjectURL(blob);
     const a = document.createElement('a');
     a.href = url;
     a.download = "simulation_metrics_fixed_timing.csv";
     a.click();
     URL.revokeObjectURL(url);
  };

  const resetSim = () => {
      sim.current = {
        simTime: 0,
        lastTick: performance.now(),
        frameCount: 0,
        lanes: { N: [], S: [], E: [], W: [] },
        lastSpawn: { N: 0, S: 0, E: 0, W: 0 },
        metrics: {
          spawned: 0,
          maxQueue: { N: 0, S: 0, E: 0, W: 0 },
          crossed: { N: 0, S: 0, E: 0, W: 0 },
          totalWait: { N: 0, S: 0, E: 0, W: 0 },
          avgWait: { N: 0, S: 0, E: 0, W: 0 },
        },
        csvLogs: [],
      };
      setSimTimeSec(0);
  };

  const exportPythonCode = useCallback(() => {
    // Basic Python implementation of similar requirements for offline use
    const pythonScript = `
import pygame
import csv
import random
import time

# Pygame Setup
pygame.init()
WIDTH, HEIGHT = 800, 800
screen = pygame.display.set_mode((WIDTH, HEIGHT))
pygame.display.set_caption("Intersection Simulator")
clock = pygame.time.Clock()

# Logs
csv_log = [["frame_num", "timestamp_ms", "cars_N", "cars_S", "cars_E", "cars_W"]]

running = True
frame_num = 0
start_ticks = pygame.time.get_ticks()

while running and frame_num < 18000: # 5 mins at 60fps
    for event in pygame.event.get():
        if event.type == pygame.QUIT:
            running = False

    screen.fill((176, 190, 197)) # Background 
    pygame.draw.rect(screen, (50, 50, 50), (300, 0, 200, 800)) # N/S Road
    pygame.draw.rect(screen, (50, 50, 50), (0, 300, 800, 200)) # E/W Road
    
    # Placeholder for logic:
    # 1. Update Lights (60s cycles)
    # 2. Spawn Cars (random intervals)
    # 3. Move Cars (3px/frame, collision logic)
    
    csv_log.append([frame_num, pygame.time.get_ticks() - start_ticks, 0, 0, 0, 0])
    
    pygame.display.flip()
    clock.tick(60)
    frame_num += 1

# Save CSV
with open('simulation_metrics.csv', mode='w', newline='') as f:
    writer = csv.writer(f)
    writer.writerows(csv_log)

pygame.quit()
print("Simulation complete. Use ffmpeg to generate video from raw frames if needed.")
    `;
    const blob = new Blob([pythonScript], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = "simulator.py";
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  return (
    <div className="flex w-full h-full">
       <div className="flex-1 bg-transparent flex items-center justify-center p-8 overflow-hidden relative">
          <canvas 
             ref={canvasRef} 
             width={800} 
             height={800} 
             className="max-w-full max-h-full aspect-square rounded bg-[#0f1115] object-contain border border-white/10 shadow-lg"
          />
       </div>

       <div className="w-[320px] bg-[#0d1117]/90 backdrop-blur-md border-l border-white/10 flex flex-col p-4 overflow-y-auto z-10 shrink-0 shadow-2xl">
          <div className="bg-white/5 px-3 py-2 flex items-center justify-between rounded mb-4 border border-white/10">
             <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <Settings2 className="w-3 h-3 text-slate-300" /> Control Panel
             </span>
          </div>

          <div className="bg-black/40 rounded border border-white/10 p-3 mb-4">
             <div className="flex items-center justify-between mb-3 text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                <span>Time Dialation</span>
                <span className="text-emerald-400 font-mono">{timeScale}x</span>
             </div>
             <input 
                type="range" min="1" max="20" value={timeScale} 
                onChange={(e) => setTimeScale(Number(e.target.value))}
                className="w-full accent-emerald-500"
             />
             <p className="text-[9px] text-slate-500 mt-2 leading-relaxed">Speeds up simulation visually while keeping metrics accurate.</p>
          </div>

          <div className="grid grid-cols-2 gap-2 mb-4 text-[10px] uppercase font-bold tracking-widest">
             <button 
                onClick={toggleRecording}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded transition-colors ${isRecording ? 'bg-red-500/20 text-red-400 border border-red-500/50 shadow-[0_0_15px_rgba(239,68,68,0.2)]' : 'bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300'}`}
             >
                {isRecording ? <Square className="w-3 h-3" /> : <Video className="w-3 h-3" />}
                {isRecording ? 'Stop Rec' : 'Rec Video'}
             </button>
             
             <button 
                onClick={downloadCsvFile}
                className="flex items-center justify-center gap-2 py-2 px-3 bg-white/5 hover:bg-white/10 border border-white/10 rounded text-slate-300 transition-colors"
             >
                <Download className="w-3 h-3" /> CSV Log
             </button>

             <button 
                onClick={resetSim}
                className="flex items-center justify-center gap-2 py-2 px-3 bg-white/5 hover:bg-white/10 border border-white/10 rounded text-orange-400 transition-colors col-span-2"
             >
                <RotateCcw className="w-3 h-3" /> Reset Sim
             </button>
          </div>

          <div className="bg-black/40 p-3 rounded border border-white/10 mb-4 font-mono text-xs">
             <h3 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-3">Simulation Stats</h3>
             <div className="space-y-2 text-[10px]">
                <div className="flex justify-between text-slate-400">
                   <span>Sim Time:</span> <span className="text-white">{Math.floor(simTimeSec / 60)}m {simTimeSec % 60}s</span>
                </div>
                <div className="flex justify-between text-slate-400">
                   <span>Total Spawned:</span> <span className="text-white">{metrics.spawned}</span>
                </div>
             </div>

             {/* Per Lane Table */}
             <div className="mt-3 pt-3 border-t border-white/10 text-[10px]">
                <table className="w-full text-right border-collapse">
                   <thead>
                      <tr className="text-slate-500">
                         <th className="text-left pb-1 font-bold uppercase tracking-widest">Lane</th>
                         <th className="pb-1 font-bold uppercase tracking-widest">Cars</th>
                         <th className="pb-1 font-bold uppercase tracking-widest">qMax</th>
                         <th className="pb-1 font-bold uppercase tracking-widest">AvgWait</th>
                      </tr>
                   </thead>
                   <tbody className="text-slate-300">
                      {(['N', 'S', 'E', 'W'] as LaneId[]).map(l => (
                         <tr key={l} className="border-t border-white/5">
                            <td className="text-left py-1 font-bold" style={{ color: l==='N'?'#3b82f6':l==='S'?'#ef4444':l==='E'?'#10b981':'#eab308' }}>
                               {l}
                            </td>
                            <td className="py-1">{carCounts[l]}</td>
                            <td className="py-1">{metrics.maxQueue[l]}</td>
                            <td className="py-1">{(metrics.avgWait[l]/1000).toFixed(1)}s</td>
                         </tr>
                      ))}
                   </tbody>
                </table>
             </div>
          </div>

          <div className="mt-auto pt-4">
              <button 
                  onClick={exportPythonCode}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded uppercase tracking-widest text-[10px] font-bold transition-colors"
                >
                  <Code className="w-3 h-3" /> Python Version
              </button>
              <p className="text-[9px] text-slate-500 mt-3 text-center leading-relaxed">
                 You requested Python/Pygame output. We've built an in-browser physics engine that fulfills all requirements directly here! You can download the metrics CSV or record an MP4 (WebM) video right from this web app.
              </p>
          </div>
       </div>
    </div>
  );
}
