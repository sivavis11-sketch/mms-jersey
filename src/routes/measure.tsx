import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Minus, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import mmsJersey from "@/assets/mms-jersey.jpg";
import { Logo, Tag } from "@/components/brand";
import { SizeGuideTable } from "@/components/size-guide";
import { supabase } from "@/integrations/supabase/client";
import type { CoachPlayer, JerseySettings } from "@/integrations/supabase/types";
import { gradeLabel, guideFor, initials, sizeForChest } from "@/lib/jersey";

export const Route = createFileRoute("/measure")({
  head: () => ({ meta: [{ title: "Measure players · MMS Jersey" }] }),
  component: MeasurePage,
});

const STEP = 0.5;
const QUEUE_SHOWN = 8;
const PIN_KEY = "mms-coach-pin";

function storedPin() {
  try {
    return sessionStorage.getItem(PIN_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * A phone screen for the coach, opened with the coach PIN: measure each player's chest (the
 * jersey size follows from the size chart) and set the jersey number and name to print.
 */
function MeasurePage() {
  const [ready, setReady] = useState(false);
  const [pin, setPin] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [players, setPlayers] = useState<CoachPlayer[]>([]);
  const [settings, setSettings] = useState<JerseySettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [currentId, setCurrentId] = useState<string | null>(null);
  const [chest, setChest] = useState("");
  const [number, setNumber] = useState("");
  const [print, setPrint] = useState("");
  const [search, setSearch] = useState("");
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<
    { id: string; name: string; chest: number; size: string; number: number | null }[]
  >([]);
  const [saving, setSaving] = useState(false);
  const [savedName, setSavedName] = useState<string | null>(null);

  async function unlock(tryPin: string) {
    setPinError(null);
    const { data: state, error: pinErr } = await supabase.rpc("jersey_coach_check_pin", {
      p_pin: tryPin,
    });
    if (pinErr || state !== "ok") {
      try {
        sessionStorage.removeItem(PIN_KEY);
      } catch {
        /* private mode */
      }
      setPinError(
        state === "locked"
          ? "Too many wrong PINs. Please wait 10 minutes."
          : pinErr
            ? pinErr.message
            : "Wrong PIN",
      );
      setReady(true);
      return;
    }
    const [p, s] = await Promise.all([
      supabase.rpc("jersey_coach_list_players", { p_pin: tryPin }),
      supabase.rpc("jersey_get_settings"),
    ]);
    if (p.error || s.error) setError((p.error ?? s.error)!.message);
    setPlayers(p.data ?? []);
    if (s.data) setSettings(s.data);
    try {
      sessionStorage.setItem(PIN_KEY, tryPin);
    } catch {
      /* private mode */
    }
    setPin(tryPin);
    setUnlocked(true);
    setReady(true);
  }

  useEffect(() => {
    const saved = storedPin();
    if (saved) void unlock(saved);
    else setReady(true);
  }, []);

  // The cup teams (or football players): those who need a jersey and have no size yet come first.
  const team = useMemo(
    () => players.filter((p) => p.is_active && (p.team || p.is_football) && !p.has_jersey),
    [players],
  );
  const measured = team.filter((p) => p.jersey_size).length;
  const queue = team.filter((p) => !p.jersey_size && !skipped.has(p.id));
  const current = players.find((p) => p.id === currentId) ?? queue[0] ?? null;

  // Show the chosen player's saved chest size when they change.
  useEffect(() => {
    setChest(current?.chest_in != null ? String(Number(current.chest_in)) : "");
    setNumber(current?.jersey_number != null ? String(current.jersey_number) : "");
    setPrint(current?.print_name ?? "");
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = search.trim().toLowerCase();
  const matches =
    q.length < 2
      ? []
      : players
          .filter(
            (p) =>
              p.is_active &&
              [p.full_name, p.admission_no].some((v) =>
                String(v ?? "")
                  .toLowerCase()
                  .includes(q),
              ),
          )
          .slice(0, 8);

  const chart = settings?.size_chart ?? [];
  const chestNum = Number(chest);
  const chestOk = chest !== "" && chestNum >= 5 && chestNum <= 40;
  const size = chestOk ? sizeForChest(chart, chestNum) : null;
  const guide = guideFor(size);
  const numberVal = number === "" ? null : Number(number);
  // Another player in the same team already wearing this number.
  const clash =
    current?.team && numberVal != null
      ? players.find(
          (p) =>
            p.id !== current.id &&
            p.is_active &&
            p.team === current.team &&
            p.jersey_number === numberVal,
        )
      : undefined;

  function pick(id: string) {
    setCurrentId(id);
    setSearch("");
    setSavedName(null);
  }

  function nudge(by: number) {
    const base = chest !== "" ? chestNum : (done[0]?.chest ?? 15);
    const next = Math.min(40, Math.max(5, Math.round((base + (chest !== "" ? by : 0)) * 2) / 2));
    setChest(String(next));
  }

  function nextAfter(id: string, extraSkip?: string) {
    const rest = queue.filter((p) => p.id !== id && p.id !== extraSkip);
    setCurrentId(rest[0]?.id ?? null);
  }

  async function saveAndNext() {
    if (!current || !chestOk || !size || saving || clash) return;
    setSaving(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc("jersey_coach_save_player", {
      p_pin: pin,
      p_id: current.id,
      p_chest_in: chestNum,
      p_jersey_number: numberVal,
      p_print_name: print.trim() || null,
    });
    setSaving(false);
    if (rpcError || !data || data.error) {
      setError(rpcError?.message ?? data?.error ?? "Not saved. Please try again.");
      return;
    }
    setPlayers((rows) =>
      rows.map((r) =>
        r.id === current.id
          ? {
              ...r,
              chest_in: data.chest_in ?? null,
              jersey_size: data.jersey_size ?? null,
              jersey_number: data.jersey_number ?? null,
              print_name: data.print_name ?? null,
            }
          : r,
      ),
    );
    setDone((d) => [
      {
        id: current.id,
        name: current.full_name,
        chest: chestNum,
        size: data.jersey_size ?? size,
        number: data.jersey_number ?? null,
      },
      ...d.filter((x) => x.id !== current.id),
    ]);
    setSavedName(
      `${current.full_name} · size ${data.jersey_size ?? size}` +
        (data.jersey_number != null ? ` · No. ${data.jersey_number}` : ""),
    );
    nextAfter(current.id);
  }

  function skip() {
    if (!current) return;
    setSkipped((s) => new Set(s).add(current.id));
    setSavedName(null);
    nextAfter(current.id, current.id);
  }

  if (!ready)
    return (
      <Frame>
        <p className="py-24 text-center text-ink-2">Opening…</p>
      </Frame>
    );
  if (!unlocked)
    return (
      <Frame>
        <form
          className="card mx-auto mt-8 grid max-w-sm gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (pinInput) void unlock(pinInput);
          }}
        >
          <div
            className="relative overflow-hidden rounded-t-[13px]"
            style={{ margin: "calc(-1 * clamp(20px, 3vw, 32px))", marginBottom: 0 }}
          >
            <img src={mmsJersey} alt="Official MMS jersey" className="h-44 w-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/40 to-transparent" />
          </div>
          <h1 className="h-md">Coach</h1>
          <p className="text-sm text-ink-2">
            Enter the coach PIN to measure players and set their number and name.
          </p>
          <input
            aria-label="Coach PIN"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 8))}
            inputMode="numeric"
            type="password"
            autoComplete="off"
            autoFocus
            placeholder="PIN"
            className="h-16 w-full rounded-xl border-2 border-brand bg-ink text-center font-display text-4xl tracking-[0.4em] focus:outline-none"
          />
          {pinError && <p className="text-sm text-bad">{pinError}</p>}
          <button type="submit" disabled={!pinInput} className="pill py-4 text-base">
            Open
          </button>
        </form>
      </Frame>
    );

  return (
    <Frame>
      <div className="mt-6 flex items-baseline justify-between gap-3">
        <h1 className="label text-brand">Measure players</h1>
        <span className="font-display text-2xl tabular-nums">
          {measured} / {team.length}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className="h-full bg-white"
          style={{ width: `${team.length ? (measured / team.length) * 100 : 0}%` }}
        />
      </div>
      <p className="mt-1.5 text-xs text-ink-3">Team players needing a jersey, with a size</p>

      <label className="relative mt-5 block">
        <span className="sr-only">Search a player</span>
        <Search className="absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-3" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name or admission no."
          autoComplete="off"
          className="w-full rounded-lg border border-line bg-panel py-3.5 pr-4 pl-11 text-[15px] placeholder:text-white/30 focus:border-brand focus:outline-none"
        />
      </label>
      {q.length >= 2 && (
        <div className="mt-2 grid gap-1.5">
          {matches.length === 0 ? (
            <p className="text-sm text-ink-3">No player found.</p>
          ) : (
            matches.map((p) => <PlayerRow key={p.id} player={p} onClick={() => pick(p.id)} />)
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-bad-bg px-4 py-3 text-sm text-bad">
          {error}
        </p>
      )}
      {savedName && (
        <p className="mt-4 flex items-center gap-2 rounded-lg bg-ok-bg px-4 py-3 text-sm text-ok">
          <CheckCircle2 className="size-4 flex-none" /> Saved {savedName}
        </p>
      )}

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        {current ? (
          <div className="card grid gap-4">
            <div className="grid grid-cols-[44px_minmax(0,1fr)] items-center gap-3">
              <span className="grid size-11 place-items-center rounded-lg bg-paper font-display text-brand">
                {initials(current.full_name)}
              </span>
              <span className="min-w-0">
                <b className="block truncate text-[17px]">{current.full_name}</b>
                <span className="text-xs text-ink-3">
                  Adm. {current.admission_no ?? "—"} · {gradeLabel(current.class_name)}
                  {current.team ? ` · ${current.team}` : current.is_football ? " · Football" : ""}
                </span>
              </span>
            </div>

            <div>
              <div className="label text-ink-2">Chest, armpit to armpit (inches)</div>
              <div className="mt-2 grid grid-cols-[56px_minmax(0,1fr)_56px] items-center gap-2">
                <button
                  type="button"
                  aria-label="Half an inch less"
                  onClick={() => nudge(-STEP)}
                  className="grid h-14 place-items-center rounded-xl border border-line bg-ink"
                >
                  <Minus className="size-5" />
                </button>
                <input
                  aria-label="Chest size in inches"
                  value={chest}
                  onChange={(e) => setChest(e.target.value.replace(/[^\d.]/g, "").slice(0, 4))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveAndNext();
                  }}
                  inputMode="decimal"
                  placeholder="—"
                  className="h-[72px] w-full rounded-xl border-2 border-brand bg-ink text-center font-display text-[40px] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label="Half an inch more"
                  onClick={() => nudge(STEP)}
                  className="grid h-14 place-items-center rounded-xl border border-line bg-ink"
                >
                  <Plus className="size-5" />
                </button>
              </div>
              {chest !== "" && !chestOk && (
                <p className="mt-2 text-xs text-bad">Type the chest in inches, for example 15.5.</p>
              )}
            </div>

            <div
              className={`grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 rounded-xl px-4 py-3.5 ${
                size ? "bg-brand text-white" : "border border-line bg-ink text-ink-3"
              }`}
            >
              <b className="row-span-2 font-display text-5xl leading-none font-normal">
                {size ?? "—"}
              </b>
              <span className="label">Jersey size</span>
              <span className="text-sm">
                {guide ? `Length ${guide.length} in · ${guide.fit}` : "Type the chest size"}
              </span>
            </div>

            <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-2">
              <label className="grid gap-1.5">
                <span className="label text-ink-2">Number</span>
                <input
                  value={number}
                  onChange={(e) => setNumber(e.target.value.replace(/\D/g, "").slice(0, 2))}
                  inputMode="numeric"
                  placeholder="0–99"
                  className={`h-14 w-full rounded-xl border-2 bg-ink text-center font-display text-3xl focus:outline-none ${
                    clash ? "border-bad" : "border-line focus:border-brand"
                  }`}
                />
              </label>
              <label className="grid gap-1.5">
                <span className="label text-ink-2">Name to print</span>
                <input
                  value={print}
                  onChange={(e) =>
                    setPrint(
                      e.target.value
                        .toUpperCase()
                        .replace(/[^A-Z .'-]/g, "")
                        .slice(0, 12),
                    )
                  }
                  autoCapitalize="characters"
                  autoComplete="off"
                  placeholder={current.full_name.split(" ")[0]?.slice(0, 12)}
                  className="h-14 w-full rounded-xl border-2 border-line bg-ink px-3 font-display text-2xl tracking-wide focus:border-brand focus:outline-none"
                />
              </label>
            </div>
            {clash && (
              <p className="-mt-2 text-xs text-bad">
                No. {numberVal} is already taken in {current.team} by {clash.full_name}.
              </p>
            )}

            <button
              type="button"
              disabled={!size || saving || !!clash}
              onClick={() => void saveAndNext()}
              className="pill py-4 text-base"
            >
              {saving ? "Saving…" : "Save and next player"}
            </button>
            {!current.jersey_size && (
              <button type="button" onClick={skip} className="pill pill-ghost">
                Skip for now
              </button>
            )}
          </div>
        ) : (
          <div className="card text-center">
            <p className="font-condensed text-lg tracking-wide uppercase">All done</p>
            <p className="mt-1 text-sm text-ink-2">
              {skipped.size
                ? `Every football player has a size, except ${skipped.size} you skipped.`
                : "Every football player has a size."}{" "}
              Search above to change anyone.
            </p>
            {skipped.size > 0 && (
              <button
                type="button"
                onClick={() => setSkipped(new Set())}
                className="pill pill-ghost mt-4"
              >
                Show skipped players
              </button>
            )}
          </div>
        )}
        <aside className="overflow-x-auto rounded-xl border border-line bg-panel p-4 sm:p-5">
          <h2 className="label mb-3 text-brand">Size guide</h2>
          <SizeGuideTable highlight={size} />
        </aside>
      </div>

      <h2 className="label mt-8 text-ink-2">Still to measure · {queue.length}</h2>
      <div className="mt-2 grid gap-1.5">
        {queue.slice(0, QUEUE_SHOWN).map((p) => (
          <PlayerRow
            key={p.id}
            player={p}
            onClick={() => pick(p.id)}
            tag={
              p.id === current?.id ? (
                <Tag tone="warn">Measuring</Tag>
              ) : (
                <Tag tone="plain">No size</Tag>
              )
            }
          />
        ))}
        {queue.length > QUEUE_SHOWN && (
          <p className="text-xs text-ink-3">…and {queue.length - QUEUE_SHOWN} more</p>
        )}
      </div>

      {done.length > 0 && (
        <>
          <h2 className="label mt-6 text-ink-2">Done today · {done.length}</h2>
          <div className="mt-2 grid gap-1.5">
            {done.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => pick(d.id)}
                className="flex items-center justify-between gap-3 rounded-lg border border-line bg-ink px-3 py-2.5 text-left"
              >
                <span>
                  <b className="block text-sm">{d.name}</b>
                  <span className="text-xs text-ink-3">
                    {d.chest} in{d.number != null ? ` · No. ${d.number}` : ""}
                  </span>
                </span>
                <Tag tone="ok">Size {d.size}</Tag>
              </button>
            ))}
          </div>
        </>
      )}

      <p className="mt-6 pb-12 text-center text-xs text-ink-3">
        <button
          type="button"
          className="underline"
          onClick={() => {
            try {
              sessionStorage.removeItem(PIN_KEY);
            } catch {
              /* private mode */
            }
            setUnlocked(false);
            setPin("");
            setPinInput("");
            setPlayers([]);
          }}
        >
          Log out
        </button>
      </p>
    </Frame>
  );
}

function PlayerRow({
  player,
  onClick,
  tag,
}: {
  player: CoachPlayer;
  onClick: () => void;
  tag?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center justify-between gap-3 rounded-lg border border-line bg-ink px-3 py-2.5 text-left hover:border-white/40"
    >
      <span className="min-w-0">
        <b className="block truncate text-sm">{player.full_name}</b>
        <span className="text-xs text-ink-3">
          {player.admission_no ?? "—"} · {gradeLabel(player.class_name)}
          {player.team ? ` · ${player.team}` : ""}
          {player.jersey_number != null ? ` · No. ${player.jersey_number}` : ""}
        </span>
      </span>
      {tag ??
        (player.has_jersey ? (
          <Tag tone="info">Has jersey</Tag>
        ) : player.jersey_size ? (
          <Tag tone="ok">Size {player.jersey_size}</Tag>
        ) : (
          <Tag tone="plain">No size</Tag>
        ))}
    </button>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-ink">
      <header className="band border-b border-white/8 bg-ink/80">
        <div className="inner flex min-h-16 items-center justify-between gap-4 py-3">
          <Logo />
          <Link to="/" className="label text-ink-2 hover:text-brand">
            Parents' site
          </Link>
        </div>
      </header>
      <main className="band">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
