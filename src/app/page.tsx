import './globals.css';

const checklist = [
  ['Next.js 15 App Router + TypeScript + Tailwind', 'output: standalone in next.config.ts'],
  ['PostgreSQL 16 + Drizzle ORM schema (§3.1, 4 tables)', 'drizzle/0000_*.sql, applied on boot (AUTO_MIGRATE=1)'],
  ['docker-compose: postgres + app + caddy', 'named pg_data volume, pg_isready healthcheck'],
  ['GET /api/health', 'service + real PG round-trip + mode(mock/live) + X-Request-Id'],
  ['POST /api/projects/:id/runs', 'M0 placeholder: real NDJSON stream, >=15s, {"type":"heartbeat"} at t=15s'],
];

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-6 py-16">
      <header className="flex flex-col gap-2">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-indigo-500">
          Atoms Demo · Milestone M0
        </p>
        <h1 className="font-serif text-4xl leading-tight">
          Skeleton in place. Workspace UI lands in M1.
        </h1>
        <p className="text-sm text-neutral-600">
          This page only proves the deployment skeleton: framework, database, container stack and
          the streaming control plane. No product UI is implemented in M0.
        </p>
      </header>

      <section className="rounded-2xl border border-[#E5E7EB] bg-white p-6 shadow-sm">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-neutral-500">
          Delivered in M0
        </h2>
        <ul className="flex flex-col divide-y divide-[#E5E7EB]">
          {checklist.map(([item, note]) => (
            <li key={item} className="flex flex-col gap-1 py-3">
              <span className="text-sm font-medium text-neutral-900">{item}</span>
              <span className="font-mono text-xs text-neutral-500">{note}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border border-[#E5E7EB] bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-neutral-500">
          Verify it yourself
        </h2>
        <pre className="overflow-x-auto rounded-xl bg-[#F7F7F5] p-4 font-mono text-xs leading-relaxed text-neutral-800">
{`curl -i http://localhost:3000/api/health
curl -N -X POST http://localhost:3000/api/projects/demo-project/runs \\
  -H 'content-type: application/json' \\
  -d '{"prompt":"build a landing page","trigger":"prompt"}'`}
        </pre>
      </section>
    </main>
  );
}
