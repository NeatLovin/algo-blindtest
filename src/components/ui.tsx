import type { ButtonHTMLAttributes, ReactNode } from "react";

const BANDS = ["#e5383b", "#2d6be4", "#d9660b", "#7b3fe4", "#d63384", "#0b7a8f", "#8a5a00", "#3d7a1f", "#b3261e", "#4453c4"];
export const bandColor = (index: number) => BANDS.at(((index % BANDS.length) + BANDS.length) % BANDS.length)!;

/** L'étiquette de prénom : un joueur est toujours représenté comme ça, partout. */
export function NameTag(props: { name: string; index: number; band?: ReactNode; size?: "s" | "m" | "l"; aside?: ReactNode; dim?: boolean }) {
  const { name, index, band, size = "m", aside, dim } = props;
  const text = { s: "text-2xl py-1.5", m: "text-3xl py-2.5", l: "text-[clamp(3rem,9vw,6.5rem)] py-5" }[size];
  return (
    <div className={`overflow-hidden rounded-xl bg-white text-ink ${dim ? "opacity-55" : ""}`}>
      <div className={`px-3 font-semibold text-white ${band ? "py-1.5 text-center" : "h-3"} ${size === "l" ? "text-xl" : "text-sm"}`}
        style={{ backgroundColor: bandColor(index) }}>{band}</div>
      <div className={`flex items-center gap-2 px-3 font-hand leading-none ${text} ${aside ? "justify-between" : "justify-center"}`}>
        <span className={`min-w-0 pb-0.5 ${aside ? "truncate" : "break-words text-center"}`}>{name}</span>
        {aside && <span className="shrink-0 font-sans text-base font-semibold tabular-nums">{aside}</span>}
      </div>
    </div>
  );
}

export function Button({ kind = "main", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "main" | "quiet" }) {
  const look = kind === "main"
    ? "bg-sun text-ink text-xl font-bold px-6 py-4 rounded-full active:translate-y-0.5 disabled:bg-chalk/20 disabled:text-chalk/70"
    : "text-chalk font-semibold px-4 py-3 rounded-full bg-felt-deep hover:bg-felt-deep/70 disabled:opacity-50";
  return <button type="button" className={`${look} ${className}`} {...rest} />;
}

export function ErrorLine({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="rounded-xl bg-ink px-4 py-3 font-medium text-chalk">{children}</p> : null;
}

export function Notice(props: { title: string; children: ReactNode; action?: string; onAction?: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-6">
      <h1 className="text-4xl">{props.title}</h1>
      <p className="text-lg">{props.children}</p>
      {props.action && <Button onClick={props.onAction}>{props.action}</Button>}
    </main>
  );
}

export function Ranking({ players, me, large }: {
  players: { id: string; pseudo: string; score: number; index: number }[]; me?: string | null; large?: boolean;
}) {
  const sorted = [...players].sort((a, b) => b.score - a.score);
  return (
    <ol className="flex flex-col gap-2">
      {sorted.map((p) => {
        const rank = 1 + sorted.filter((o) => o.score > p.score).length;
        return (
          <li key={p.id} className={`flex items-center gap-3 ${large ? "text-2xl" : "text-lg"}`}>
            <span className="w-8 shrink-0 text-right font-bold tabular-nums">{rank}</span>
            <div className={`min-w-0 flex-1 ${p.id === me ? "rounded-xl ring-4 ring-sun" : ""}`}>
              <NameTag name={p.pseudo} index={p.index} size={large && rank === 1 ? "m" : "s"} aside={`${p.score} pt${p.score > 1 ? "s" : ""}`} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
