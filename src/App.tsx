import { useAppStore } from './store/useAppStore';

export default function App() {
  const appName = useAppStore((state) => state.appName);
  const isReady = useAppStore((state) => state.isReady);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-6 text-zinc-100">
      <div className="max-w-md rounded-xl border border-zinc-800 bg-zinc-900/70 p-8 text-center shadow-lg">
        <h1 className="text-3xl font-semibold tracking-tight">{appName}</h1>
        <p className="mt-3 text-sm text-zinc-400">
          Scaffold Tauri v2 + React + TypeScript + Vite + Tailwind + Zustand.
        </p>
        <div className="mt-6 inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
          <span
            className="h-2 w-2 rounded-full bg-emerald-400"
            aria-hidden="true"
          />
          <span>{isReady ? 'Ambiente pronto' : 'Inicializando'}</span>
        </div>
      </div>
    </main>
  );
}
