import TrafficSimulator from './TrafficSimulator';

export default function App() {
  return (
    <div className="fixed inset-0 bg-[#0f1115] text-[#e2e8f0] font-sans overflow-hidden flex flex-col select-none">
      <header className="h-12 border-b border-white/10 bg-[#161b22] px-4 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded text-[10px] font-bold tracking-wider">LIVE SIMULATION</div>
          <h1 className="text-sm font-semibold tracking-tight text-slate-200">Intersection Camera Setup <span className="text-slate-500 font-normal">/ Phase 1: Fixed Timing</span></h1>
        </div>
      </header>
      
      <main className="relative flex-1 overflow-hidden">
        <TrafficSimulator />
      </main>
    </div>
  );
}
