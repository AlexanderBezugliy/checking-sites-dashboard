import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { ShinyButton } from "./ShinyButton";
import { formatKyiv, formatMs } from "../lib/format";
import { fleetHostSet, isFleetDrop, isSiteUpForDashboard } from "../lib/drop";
import {
  indexHomeLabel,
  indexKind,
  isIndexSkip,
} from "../lib/index";
import {
  hostnameOf,
  nsMatchOf,
  nsReason,
  sslDaysLeft,
  sslLabel,
  SSL_WARN_DAYS,
  httpColumnLabel,
  isOwnHomeRedirect,
} from "../lib/site";
import {
  cloakHint,
  cloakLabel,
  cloakOf,
  hasCloakColumn,
  isCloaked,
} from "../lib/cloak";
import {
  hasSubfolderColumn,
  subfolderFolderLabel,
  subfolderGlueLabel,
  subfolderHint,
  subfolderOf,
} from "../lib/subfolder";
import {
  countFoot,
  formatGscCount,
  formatGscCtr,
  formatGscPosition,
  GSC_PERIODS,
  gscFleetWindow,
  gscPeriodDays,
  gscPeriodSentence,
  gscTitle,
  latestPeriodGsc,
  positionFoot,
  projectGsc,
  shareFoot,
  type GscFoot,
  type GscPeriodId,
} from "../lib/gsc";
import { filterAndSortRows, hasIndexColumn, nextSort } from "../lib/table";
import {
  INDEX_SUBMIT_TOKENS,
  indexSubmitCountLabel,
  indexSubmitUrls,
} from "../lib/indexQueue";
import { readIndexSent, rememberIndexSent, type IndexSent } from "../lib/indexSent";
import { requestIndexSubmit } from "../lib/indexSubmitClient";
import type { GscInfo, Metrics, SiteRow, SortDir, SortKey, TableFilter } from "../types";
import { MenuSelect, type MenuGroup } from "./MenuSelect";
import { SiteIndexDetail } from "./SiteIndexDetail";

const MOBILE_TABLE = "(max-width: 720px)";

const FILTER_HTTP: TableFilter[] = ["all", "200", "302", "503", "down", "ssl"];
const FILTER_NS: TableFilter[] = ["ns", "nsok", "nsbad", "nsskip"];
const FILTER_INDEX: TableFilter[] = [
  "indexissue",
  "indexok",
  "indexbad",
  "indexpartial",
  "indexstale",
  "indexnoindex",
  "indexskip",
  "indexdrop",
  "indexunknown",
];

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "host", label: "хост" },
  { key: "status", label: "HTTP" },
  { key: "cloak", label: "клоака" },
  { key: "subfolder", label: "подпапка" },
  { key: "glue", label: "склейка" },
  { key: "ns", label: "NS" },
  { key: "ssl", label: "SSL" },
  { key: "index", label: "индекс" },
  { key: "duration", label: "время" },
  { key: "clicks", label: "клики" },
  { key: "impressions", label: "показы" },
  { key: "position", label: "место" },
  { key: "ctr", label: "доля кликов" },
];

function filterCaption(
  id: TableFilter,
  metrics: Metrics,
): { label: string; count: number } {
  if (id === "all") return { label: "все", count: metrics.total };
  if (id === "200") return { label: "200", count: metrics.http200 };
  if (id === "302") return { label: "302", count: metrics.http302 };
  if (id === "503") return { label: "503", count: metrics.cloak503 };
  if (id === "ns") return { label: "NS", count: metrics.nsProblems.length };
  if (id === "nsok") return { label: "совпало", count: metrics.nsMatchOk };
  if (id === "nsbad") return { label: "не совпало", count: metrics.nsMatchBad };
  if (id === "nsskip") return { label: "без эталона", count: metrics.nsMatchSkip };
  if (id === "ssl") return { label: "SSL", count: metrics.sslLive };
  if (id === "indexissue") return { label: "индексация", count: metrics.indexIssues };
  if (id === "indexok") return { label: "индекс ✓", count: metrics.homesIndexed };
  if (id === "indexbad") return { label: "не в индексе", count: metrics.homesNotIndexed };
  if (id === "indexpartial") return { label: "частично", count: metrics.homesPartial };
  if (id === "indexstale") return { label: "stale", count: metrics.homesStale };
  if (id === "indexnoindex") return { label: "noindex", count: metrics.homesNoindex };
  if (id === "indexskip") return { label: "skip", count: metrics.homesSkip };
  if (id === "indexdrop") return { label: "drop", count: metrics.homesDrop };
  if (id === "indexunknown") return { label: "нет ответа", count: metrics.homesUnknown };
  return { label: "ответ сервера", count: metrics.failed };
}

function filterOptions(
  ids: TableFilter[],
  metrics: Metrics,
): MenuGroup<TableFilter>["options"] {
  return ids.map((id) => {
    const { label, count } = filterCaption(id, metrics);
    return { id, label, count };
  });
}

function filterGroups(metrics: Metrics, showIndex: boolean): MenuGroup<TableFilter>[] {
  const groups: MenuGroup<TableFilter>[] = [
    { id: "http", label: "HTTP", options: filterOptions(FILTER_HTTP, metrics) },
    { id: "ns", label: "NS", options: filterOptions(FILTER_NS, metrics) },
  ];
  if (showIndex) {
    groups.push({
      id: "index",
      label: "индекс",
      options: filterOptions(FILTER_INDEX, metrics),
    });
  }
  return groups;
}

export function SiteTable({
  rows,
  metrics,
  filter,
  jumpToken = 0,
  gscCheckedAt = null,
  onFilterChange,
}: {
  rows: SiteRow[];
  metrics: Metrics;
  filter: TableFilter;
  jumpToken?: number;
  gscCheckedAt?: string | null;
  onFilterChange: (filter: TableFilter) => void;
}) {
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("duration");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState<Record<string, true>>({});
  const [sent, setSent] = useState<Record<string, IndexSent>>(() => readIndexSent());
  const [submitting, setSubmitting] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "down"; text: string } | null>(null);
  const [gscPeriod, setGscPeriod] = useState<GscPeriodId>("14");
  const compact = useMediaQuery(MOBILE_TABLE);
  const wrapRef = useRef<HTMLElement>(null);
  const showIndex = hasIndexColumn(rows);
  const showSubfolder = hasSubfolderColumn(rows);
  const showCloak = hasCloakColumn(rows);
  const fleetHosts = useMemo(() => fleetHostSet(rows), [rows]);
  const periodDays = gscPeriodDays(gscPeriod);
  const viewed = useMemo(
    () =>
      rows.map((row) => ({
        ...row,
        gsc: projectGsc(row.gsc, periodDays),
      })),
    [rows, periodDays],
  );

  const visible = useMemo(
    () => filterAndSortRows(viewed, query, filter, sortKey, sortDir),
    [viewed, query, filter, sortKey, sortDir],
  );
  const sentUrls = useMemo(() => new Set(Object.keys(sent)), [sent]);
  const eligibleBySite = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of visible) {
      map.set(row.url, indexSubmitUrls(row, sentUrls, isFleetDrop(row, fleetHosts)));
    }
    return map;
  }, [visible, sentUrls, fleetHosts]);
  const eligibleUrls = useMemo(() => [...eligibleBySite.values()].flat(), [eligibleBySite]);
  const pickedUrls = useMemo(
    () => eligibleUrls.filter((url) => picked[url]),
    [eligibleUrls, picked],
  );
  const allPicked = eligibleUrls.length > 0 && pickedUrls.length === eligibleUrls.length;
  const somePicked = pickedUrls.length > 0;

  useEffect(() => {
    if (!jumpToken) return;
    const node = wrapRef.current;
    if (!node) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    if (reduced) return;
    node.classList.remove("is-jump");
    void node.offsetWidth;
    node.classList.add("is-jump");
  }, [jumpToken]);

  function toggleSort(key: SortKey) {
    const next = nextSort(sortKey, sortDir, key);
    setSortKey(next.sortKey);
    setSortDir(next.sortDir);
  }

  function toggleRow(url: string) {
    setExpanded((prev) => ({ ...prev, [url]: !prev[url] }));
  }

  function togglePage(url: string) {
    setPicked((prev) => {
      const next = { ...prev };
      if (next[url]) delete next[url];
      else next[url] = true;
      return next;
    });
  }

  function toggleSite(urls: string[]) {
    setPicked((prev) => {
      const next = { ...prev };
      const allOn = urls.length > 0 && urls.every((url) => next[url]);
      if (allOn) {
        for (const url of urls) delete next[url];
      } else {
        for (const url of urls) next[url] = true;
      }
      return next;
    });
  }

  function toggleAllPicked() {
    setPicked((prev) => {
      const next = { ...prev };
      const allOn = eligibleUrls.length > 0 && eligibleUrls.every((url) => next[url]);
      if (allOn) {
        for (const url of eligibleUrls) delete next[url];
      } else {
        for (const url of eligibleUrls) next[url] = true;
      }
      return next;
    });
  }

  async function send(urls: string[]) {
    if (!urls.length || submitting) return;
    const reserve = urls.length * INDEX_SUBMIT_TOKENS;
    const agreed = window.confirm(
      `Отправить ${indexSubmitCountLabel(urls.length)} в SpeedyIndex?\n\nПока задача в работе, на балансе должно быть ${reserve} токенов. Спишутся только страницы, которые Google проиндексирует.`,
    );
    if (!agreed) return;
    setSubmitting(true);
    setNote(null);
    try {
      const result = await requestIndexSubmit(urls);
      if (result.ok) {
        const accepted = result.accepted.length ? result.accepted : urls;
        setSent(rememberIndexSent(accepted, result.taskId ?? ""));
        setPicked({});
        setNote({ tone: "ok", text: result.message });
      } else {
        setNote({ tone: "down", text: result.message });
      }
    } catch {
      setNote({ tone: "down", text: "Не удалось связаться с сервером панели" });
    } finally {
      setSubmitting(false);
    }
  }

  const colSpan =
    10 + (showIndex ? 1 : 0) + (showSubfolder ? 2 : 0) + (showCloak ? 1 : 0);
  const hiddenSorts = new Set<SortKey>();
  if (!showIndex) hiddenSorts.add("index");
  if (!showCloak) hiddenSorts.add("cloak");
  if (!showSubfolder) {
    hiddenSorts.add("subfolder");
    hiddenSorts.add("glue");
  }
  const sortChoices = SORT_OPTIONS.filter((option) => !hiddenSorts.has(option.key));
  const gscWindow = gscFleetWindow(viewed);
  const gscSentence = gscPeriodSentence(latestPeriodGsc(viewed));
  const showGscPeriod = rows.some((row) => row.gsc != null);
  const sortLabel = sortChoices.find((option) => option.key === sortKey)?.label ?? sortKey;
  const activeFilter = filterCaption(filter, metrics);

  return (
    <section
      id="site-table"
      ref={wrapRef}
      className="table-wrap reveal delay-5"
      onAnimationEnd={(event) => {
        if (event.animationName === "table-arrive") {
          event.currentTarget.classList.remove("is-jump");
        }
      }}
    >
      <div className="toolbar">
        <p className="table-count">
          {visible.length} из {rows.length}
        </p>
        <label className="site-search">
          <Search size={16} aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              showSubfolder
                ? "Поиск по домену, NS, индексу или подпапке…"
                : "Поиск по домену, NS или индексу…"
            }
            aria-label={
              showSubfolder
                ? "Поиск по домену, NS, индексу или подпапке"
                : "Поиск по домену, NS или индексу"
            }
          />
        </label>
        <MenuSelect
          label="фильтр"
          value={filter}
          valueLabel={activeFilter.label}
          valueCount={activeFilter.count}
          groups={filterGroups(metrics, showIndex)}
          onChange={onFilterChange}
        />
        {showIndex ? (
          <div className="index-submit">
            <ShinyButton disabled={pickedUrls.length === 0 || submitting} onClick={() => void send(pickedUrls)}>
              {submitting ? "Отправляю…" : pickedUrls.length ? `В индекс · ${pickedUrls.length}` : "В индекс"}
            </ShinyButton>
            {note ? <p className={`index-submit-note ${note.tone}`}>{note.text}</p> : null}
          </div>
        ) : null}
        {compact ? (
          <MenuSelect
            label="сортировка"
            value={sortKey}
            valueLabel={`${sortLabel}${sortDir === "asc" ? " ↑" : " ↓"}`}
            groups={[
              {
                id: "sort",
                options: sortChoices.map((option) => ({
                  id: option.key,
                  label:
                    option.key === sortKey
                      ? `${option.label}${sortDir === "asc" ? " ↑" : " ↓"}`
                      : option.label,
                })),
              },
            ]}
            onChange={toggleSort}
          />
        ) : null}
      </div>
      {showGscPeriod ? (
        <div className="gsc-period-bar">
          <label className="gsc-period">
            <span>Показы и клики за</span>
            <select
              value={gscPeriod}
              aria-label="Период показов и кликов"
              onChange={(event) => setGscPeriod(event.target.value as GscPeriodId)}
            >
              {GSC_PERIODS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {gscSentence ? <p className="gsc-period-dates">{gscSentence}</p> : null}
          {gscCheckedAt ? (
            <p className="gsc-period-dates">Проверено {formatKyiv(gscCheckedAt)}</p>
          ) : null}
          {gscWindow ? <p className="gsc-range sr-only">{gscWindow}</p> : null}
        </div>
      ) : null}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>
                <span className="status-head">
                  {showIndex ? (
                    <IndexPick
                      checked={allPicked}
                      indeterminate={somePicked}
                      disabled={eligibleUrls.length === 0}
                      label="Выбрать все страницы не в индексе"
                      onChange={toggleAllPicked}
                    />
                  ) : null}
                  состояние
                </span>
              </th>
              <SortTh
                label="хост"
                active={sortKey === "host"}
                dir={sortDir}
                onClick={() => toggleSort("host")}
              />
              <SortTh
                label="HTTP"
                active={sortKey === "status"}
                dir={sortDir}
                onClick={() => toggleSort("status")}
              />
              {showCloak ? (
                <SortTh
                  label="клоака"
                  active={sortKey === "cloak"}
                  dir={sortDir}
                  onClick={() => toggleSort("cloak")}
                />
              ) : null}
              {showSubfolder ? (
                <>
                  <SortTh
                    label="подпапка"
                    active={sortKey === "subfolder"}
                    dir={sortDir}
                    onClick={() => toggleSort("subfolder")}
                  />
                  <SortTh
                    label="склейка"
                    active={sortKey === "glue"}
                    dir={sortDir}
                    onClick={() => toggleSort("glue")}
                  />
                </>
              ) : null}
              <SortTh
                label="NS"
                active={sortKey === "ns"}
                dir={sortDir}
                onClick={() => toggleSort("ns")}
              />
              {showIndex ? (
                <SortTh
                  label="индекс"
                  active={sortKey === "index"}
                  dir={sortDir}
                  onClick={() => toggleSort("index")}
                />
              ) : null}
              <SortTh
                label="SSL"
                active={sortKey === "ssl"}
                dir={sortDir}
                onClick={() => toggleSort("ssl")}
              />
              <SortTh
                label="время"
                active={sortKey === "duration"}
                dir={sortDir}
                onClick={() => toggleSort("duration")}
              />
              <SortTh
                label="клики"
                active={sortKey === "clicks"}
                dir={sortDir}
                onClick={() => toggleSort("clicks")}
              />
              <SortTh
                label="показы"
                active={sortKey === "impressions"}
                dir={sortDir}
                onClick={() => toggleSort("impressions")}
              />
              <SortTh
                label="место"
                active={sortKey === "position"}
                dir={sortDir}
                onClick={() => toggleSort("position")}
              />
              <SortTh
                label="доля кликов"
                active={sortKey === "ctr"}
                dir={sortDir}
                onClick={() => toggleSort("ctr")}
              />
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <SiteRowBlock
                key={`${row.url}-${index}`}
                row={row}
                fleetHosts={fleetHosts}
                showIndex={showIndex}
                showSubfolder={showSubfolder}
                showCloak={showCloak}
                colSpan={colSpan}
                expanded={Boolean(expanded[row.url])}
                onToggle={() => toggleRow(row.url)}
                pageUrls={eligibleBySite.get(row.url) ?? []}
                picked={picked}
                sentUrls={sentUrls}
                submitting={submitting}
                onPickSite={(urls) => toggleSite(urls)}
                onTogglePage={togglePage}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function IndexPick({
  checked,
  indeterminate = false,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="index-pick"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onChange={onChange}
    />
  );
}

function SortTh({
  label,
  active,
  dir,
  onClick,
}: {
  label: string;
  active: boolean;
  dir: SortDir;
  onClick: () => void;
}) {
  return (
    <th>
      <button
        type="button"
        className={active ? "sort on" : "sort"}
        onClick={onClick}
      >
        {label}
        {active ? (dir === "asc" ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );
}

function httpCellClass(row: SiteRow): string {
  if (isOwnHomeRedirect(row) || row.status === 200 || row.status === 301) {
    return "mono muted http-cell";
  }
  if (row.status === 302) return "mono http-cell";
  if (row.status === 503) return "mono cloak-text http-cell";
  return "mono down-text http-cell";
}

function sslCellClass(row: SiteRow): string {
  const days = sslDaysLeft(row);
  if (days == null) return "mono muted";
  if (days < 0) return "mono down-text";
  if (days <= SSL_WARN_DAYS) return "mono cloak-text";
  return "mono muted";
}

function SiteRowBlock({
  row,
  fleetHosts,
  showIndex,
  showSubfolder,
  showCloak,
  colSpan,
  expanded,
  onToggle,
  pageUrls,
  picked,
  sentUrls,
  submitting,
  onPickSite,
  onTogglePage,
}: {
  row: SiteRow;
  fleetHosts: Set<string>;
  showIndex: boolean;
  showSubfolder: boolean;
  showCloak: boolean;
  colSpan: number;
  expanded: boolean;
  onToggle: () => void;
  pageUrls: string[];
  picked: Readonly<Record<string, true>>;
  sentUrls: ReadonlySet<string>;
  submitting: boolean;
  onPickSite: (urls: string[]) => void;
  onTogglePage: (url: string) => void;
}) {
  const nsFail = nsReason(row);
  const match = nsMatchOf(row);
  const indexRowKind = indexKind(row);
  const drop = isFleetDrop(row, fleetHosts);
  const up = isSiteUpForDashboard(row, fleetHosts);
  const tone = drop
    ? ""
    : !up
      ? "down"
      : nsFail
        ? "ns-bad"
        : match === false
          ? "ns-mismatch"
          : indexRowKind === "bad"
            ? "index-bad"
            : indexRowKind === "partial" || indexRowKind === "stale"
              ? "index-warn"
              : "";
  const canExpand = showIndex && (row.index != null || isIndexSkip(row));
  const pickedCount = pageUrls.filter((url) => picked[url]).length;
  const siteChecked = pageUrls.length > 0 && pickedCount === pageUrls.length;

  return (
    <Fragment>
      <tr
        className={`${tone}${expanded ? " is-expanded" : ""}${canExpand ? " is-expandable" : ""}`}
        onClick={canExpand ? onToggle : undefined}
        onKeyDown={
          canExpand
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onToggle();
                }
              }
            : undefined
        }
        tabIndex={canExpand ? 0 : undefined}
        aria-expanded={canExpand ? expanded : undefined}
      >
        <td data-label="состояние">
          <span className="status-lead">
            {showIndex ? (
              <IndexPick
                checked={siteChecked}
                indeterminate={pickedCount > 0 && !siteChecked}
                disabled={pageUrls.length === 0 || submitting}
                label={
                  pageUrls.length
                    ? `Выбрать ${indexSubmitCountLabel(pageUrls.length)} ${hostnameOf(row.url)}`
                    : `Нет страниц вне индекса: ${hostnameOf(row.url)}`
                }
                onChange={() => onPickSite(pageUrls)}
              />
            ) : null}
            <span className={expanded ? "row-expand is-open" : canExpand ? "row-expand" : "row-expand is-placeholder"} aria-hidden>
              <ChevronDown size={16} />
            </span>
            <span
              className={`status-dot ${up ? "ok" : "down"}`}
              aria-label={up ? "живой" : "нет ответа"}
            >
              <i />
            </span>
          </span>
        </td>
        <td data-label="хост" className="host-cell">
          <a
            href={row.url}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => event.stopPropagation()}
          >
            {hostnameOf(row.url)}
          </a>
        </td>
        <td data-label="HTTP" className={httpCellClass(row)}>
          {httpColumnLabel(row)}
        </td>
        {showCloak ? <CloakCell row={row} /> : null}
        {showSubfolder ? <SubfolderCells row={row} /> : null}
        <NsCell row={row} nsFail={nsFail} />
        {showIndex ? (
          <td data-label="индекс" className="mono index-cell">
            <IndexCell row={row} isDrop={drop} />
          </td>
        ) : null}
        <td data-label="SSL" className={sslCellClass(row)}>
          {sslLabel(row)}
        </td>
        <td data-label="время" className="mono">
          {formatMs(row.duration)}
        </td>
        <GscCells info={row.gsc} />
      </tr>
      {expanded && canExpand ? (
        <tr className="index-detail-row">
          <td colSpan={colSpan}>
            <SiteIndexDetail
              row={row}
              isDrop={drop}
              sentUrls={sentUrls}
              picked={picked}
              busy={submitting}
              onTogglePage={onTogglePage}
            />
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

function GscValue({ value, foot }: { value: string; foot: GscFoot }) {
  return (
    <div className="gsc-metric">
      <span className="gsc-value">{value}</span>
      <span className="gsc-foot">
        <span className="gsc-was">{foot.was}</span>
        {foot.change ? <span className={foot.tone}>{foot.change}</span> : null}
      </span>
    </div>
  );
}

function GscCells({ info }: { info: GscInfo | null | undefined }) {
  const title = gscTitle(info);
  if (!info || info.impressions == null) {
    const mark = info?.error ? "сбой" : "—";
    return (
      <>
        <td data-label="клики" className="gsc-cell muted" title={title}>{mark}</td>
        <td data-label="показы" className="gsc-cell muted" title={title}>{mark}</td>
        <td data-label="место" className="gsc-cell muted" title={title}>{mark}</td>
        <td data-label="доля кликов" className="gsc-cell muted" title={title}>{mark}</td>
      </>
    );
  }
  return (
    <>
      <td data-label="клики" className="gsc-cell" title={title}>
        <GscValue
          value={formatGscCount(info.clicks)}
          foot={countFoot(info.clicks, info.prev_clicks)}
        />
      </td>
      <td data-label="показы" className="gsc-cell" title={title}>
        <GscValue
          value={formatGscCount(info.impressions)}
          foot={countFoot(info.impressions, info.prev_impressions)}
        />
      </td>
      <td data-label="место" className="gsc-cell" title={title}>
        <GscValue
          value={formatGscPosition(info.position)}
          foot={positionFoot(info.position, info.prev_position)}
        />
      </td>
      <td data-label="доля кликов" className="gsc-cell" title={title}>
        <GscValue
          value={formatGscCtr(info.ctr)}
          foot={shareFoot(info.ctr, info.prev_ctr)}
        />
      </td>
    </>
  );
}

function IndexCell({ row, isDrop }: { row: SiteRow; isDrop: boolean }) {
  if (isDrop) return <span className="index-label index-drop">drop</span>;
  return <span className="index-label">{indexHomeLabel(row)}</span>;
}

function CloakCell({ row }: { row: SiteRow }) {
  const info = cloakOf(row);
  const hint = cloakHint(info);
  const on = isCloaked(row);
  return (
    <td
      data-label="клоака"
      className={on ? "mono cloak-text" : "mono muted"}
      title={hint}
    >
      {cloakLabel(info)}
    </td>
  );
}

function SubfolderCells({ row }: { row: SiteRow }) {
  const info = subfolderOf(row);
  const folder = subfolderFolderLabel(info);
  const hint = subfolderHint(info);
  const glue = subfolderGlueLabel(info?.glue);
  return (
    <>
      <td data-label="подпапка" className="mono subfolder-cell" title={hint}>
        {folder}
      </td>
      <td data-label="склейка" className="mono muted">
        {glue}
      </td>
    </>
  );
}

function NsCell({
  row,
  nsFail,
}: {
  row: SiteRow;
  nsFail: string | null;
}) {
  const live = row.dns?.ns ?? [];

  return (
    <td data-label="NS" className="mono muted ns-cell">
      {live.length ? (
        <div className="ns-names">
          {live.map((name) => (
            <p key={name}>{name}</p>
          ))}
        </div>
      ) : (
        <span className="ns-live">{nsFail ?? "—"}</span>
      )}
    </td>
  );
}
