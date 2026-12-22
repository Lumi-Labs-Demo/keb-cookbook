import { NotionDataSource } from "@notionhq/custom-blocks/data-sources"
import { openPage } from "@notionhq/custom-blocks/navigation"
import { createPage, type NotionPageData } from "@notionhq/custom-blocks/pages"
import { useQuerySubscription, useTheme } from "@notionhq/custom-blocks/react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { formatFactor, formatQuantity, parseIngredients, parseSteps, scaleAmount } from "./parse"
import { HdrCookedBackground, HdrFavoriteBackground, HdrTile } from "./HdrTile"

const recipesSource = NotionDataSource.fromKey("recipes")
const cookLogSource = NotionDataSource.fromKey("cookLog")

type Row = ReturnType<typeof useQuerySubscription>["items"][number]
type Page = Row["page"]
type Writes = Parameters<Page["updateByKey"]>[0]["properties"]

type Recipe = {
  id: string
  page: Page
  name: string
  createdTime: string | null
  category: string
  timeMinutes: number | null
  servings: number | null
  ingredients: string
  checklist: string
  checklistAvailable: boolean
  favorite: boolean
  favoriteAvailable: boolean
  steps: string
  notes: string
  timesCooked: number
  rating: number
  richFields: Record<string, boolean>
}

type LogEntry = { id: string; page: Page; date: string; notes: string; adjustments: string; richFields: Record<string, boolean> }

/* ---------- property helpers ---------- */

function readText(data: NotionPageData, key: string): string {
  const p = data.getPropertyByKey(key)
  if (!p || p.restricted) return ""
  if (p.type === "title") return p.title.map(t => t.plainText ?? "").join("")
  if (p.type === "rich_text") return p.richText.map(t => t.plainText ?? "").join("")
  return ""
}

// Plain-text editors must not silently erase existing links, mentions, or styling.
function hasRichFormatting(data: NotionPageData, key: string): boolean {
  const p = data.getPropertyByKey(key)
  if (!p || p.restricted || (p.type !== "title" && p.type !== "rich_text")) return false
  const items = p.type === "title" ? p.title : p.richText
  return items.some(item => {
    const a = item.annotations as Record<string, unknown> | undefined
    const text = item.text as { link?: unknown } | undefined
    return (item.type != null && item.type !== "text") || !!text?.link || !!item.href ||
      !!a && (a.bold === true || a.italic === true || a.strikethrough === true || a.underline === true || a.code === true || (a.color != null && a.color !== "default"))
  })
}

function readNumber(data: NotionPageData, key: string): number | null {
  const p = data.getPropertyByKey(key)
  return p && !p.restricted && p.type === "number" && typeof p.number === "number" ? p.number : null
}

function toRecipe(row: Row): Recipe {
  const d = row.data
  return {
    id: row.page.target.pageId,
    page: row.page,
    name: readText(d, "name"),
    createdTime: d.createdTime,
    category: readText(d, "category"),
    timeMinutes: readNumber(d, "timeMinutes"),
    servings: readNumber(d, "servings"),
    ingredients: readText(d, "ingredients"),
    checklist: readText(d, "checklist"),
    checklistAvailable: !!d.getPropertyByKey("checklist") && !d.getPropertyByKey("checklist")?.restricted,
    favorite: d.getPropertyByKey("favorite")?.type === "checkbox" && !d.getPropertyByKey("favorite")?.restricted ? (d.getPropertyByKey("favorite") as { checkbox: boolean }).checkbox : false,
    favoriteAvailable: d.getPropertyByKey("favorite")?.type === "checkbox" && !d.getPropertyByKey("favorite")?.restricted,
    steps: readText(d, "steps"),
    notes: readText(d, "notes"),
    timesCooked: readNumber(d, "timesCooked") ?? 0,
    rating: readNumber(d, "rating") ?? 0,
    richFields: Object.fromEntries(["name", "category", "ingredients", "steps", "notes"].map(k => [k, hasRichFormatting(d, k)])),
  }
}

// Notion limits each rich text segment to 2,000 characters.
function textEntries(text: string) {
  const parts: { type: "text"; text: { content: string } }[] = []
  for (let i = 0; i < text.length; i += 1900) parts.push({ type: "text", text: { content: text.slice(i, i + 1900) } })
  return parts
}
function rt(text: string) {
  return { type: "rich_text" as const, richText: textEntries(text) }
}

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

function formatDate(iso: string, withYear = true) {
  if (!iso) return "No date"
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  })
}

function formatMinutes(min: number) {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} hr ${m} min` : `${h} hr`
}

function metaParts(r: Recipe) {
  const parts: string[] = []
  if (r.category.trim()) parts.push(r.category.trim())
  if (r.timeMinutes) parts.push(formatMinutes(r.timeMinutes))
  return parts
}

const RATING_LABELS = ["Not rated yet", "Not for me", "Okay", "Good", "Great", "Amazing"]
const TINTS = ["rose", "sage", "butter", "sky", "lilac"]
const EMOJI: [RegExp, string][] = [
  [/pot pie|pie|tart|galette/, "🥧"],
  [/pasta|spaghetti|linguine|penne|noodle|lasagna|mac/, "🍝"],
  [/ramen|pho|udon|soup|stew|chowder|broth|tonkotsu/, "🍜"],
  [/granola|oat|cereal|porridge/, "🥣"],
  [/taco|burrito|quesadilla|enchilada/, "🌮"],
  [/pizza/, "🍕"],
  [/burger|sandwich|sub/, "🍔"],
  [/salad|slaw/, "🥗"],
  [/curry|tikka|masala|dal/, "🍛"],
  [/chicken|wing/, "🍗"],
  [/steak|beef|brisket|pork|rib/, "🥩"],
  [/fish|salmon|tuna|shrimp|prawn|seafood/, "🐟"],
  [/sushi|onigiri/, "🍣"],
  [/rice|risotto|paella|bowl/, "🍚"],
  [/egg|omelet|frittata|shakshuka/, "🍳"],
  [/pancake|waffle|crepe/, "🥞"],
  [/bread|loaf|focaccia|bun|roll|biscuit/, "🍞"],
  [/cookie/, "🍪"],
  [/cake|cupcake|brownie|dessert|baking/, "🍰"],
  [/ice cream|gelato/, "🍨"],
  [/chimichurri|sauce|salsa|pesto|dressing|dip|chutney/, "🫙"],
  [/smoothie|drink|juice|lemonade|cocktail/, "🥤"],
  [/breakfast/, "🥐"],
  [/dumpling|gyoza|bao/, "🥟"],
]
function emojiFor(r: { name: string; category: string }) {
  const text = `${r.name} ${r.category}`.toLowerCase()
  return EMOJI.find(([re]) => re.test(text))?.[1] ?? "🍽️"
}

function tintFor(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return TINTS[h % TINTS.length]
}

function useIsNarrow() {
  const q = "(max-width: 760px)"
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const mql = window.matchMedia(q)
    const on = () => setNarrow(mql.matches)
    mql.addEventListener("change", on)
    return () => mql.removeEventListener("change", on)
  }, [])
  return narrow
}

/* ---------- icons ---------- */

const Icon = {
  search: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  back: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>,
  edit: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></svg>,
  plus: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>,
  minus: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>,
  reset: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4.5h4.5" /></svg>,
  check: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>,
  heart: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.5c0 4.3-5.2 7.8-8.8 10.7-3.6-2.9-8.8-6.4-8.8-10.7a4.5 4.5 0 0 1 8.8-1.3 4.5 4.5 0 0 1 8.8 1.3Z" /></svg>,
  open: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>,
  bowl: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3.5 11.5h17a8.5 8.5 0 0 1-17 0Z" />
      <path d="M9 4.5c-.6.8-.6 1.7 0 2.5M12 3.5c-.6.8-.6 1.7 0 2.5M15 4.5c-.6.8-.6 1.7 0 2.5" />
    </svg>
  ),
}

/* ---------- app ---------- */

type Filter = "all" | "favorites" | "most" | "top" | "untried" | "newest"

export function App() {
  const theme = useTheme()
  const narrow = useIsNarrow()
  const result = useQuerySubscription(recipesSource.createQuery(), { limit: 999 })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showDetail, setShowDetail] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [removedIds, setRemovedIds] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)

  const recipes = useMemo(() => result.items.map(toRecipe).filter(r => !removedIds.has(r.id)), [result.items, removedIds])
  const selected = recipes.find(r => r.id === selectedId) ?? null

  useEffect(() => {
    if (!narrow && !selectedId && recipes.length > 0) setSelectedId(recipes[0].id)
  }, [narrow, recipes, selectedId])

  function select(id: string) {
    setSelectedId(id)
    setShowDetail(true)
  }

  async function addRecipe() {
    setCreating(true)
    setError(null)
    const created = await createPage({
      parent: recipesSource,
      properties: {
        name: { type: "title", title: textEntries("New recipe") },
        timesCooked: { type: "number", number: 0 },
      },
    })
    setCreating(false)
    if (created.status === "error") return setError(created.error.message)
    const id = created.page.target.pageId
    select(id)
    setEditId(id)
  }

  const loading = result.status === "loading" && result.items.length === 0
  const showLibrary = !narrow || !showDetail
  const showRecipe = !narrow || showDetail

  return (
    <div className={`app ${narrow ? "narrow" : "wide"}`} data-theme={theme === "dark" ? "dark" : "light"}>
      {showLibrary && (
        <Library
          recipes={recipes}
          loading={loading}
          selectedId={narrow ? null : selectedId}
          onSelect={select}
          onAdd={addRecipe}
          creating={creating}
          error={error ?? (result.status === "error" ? result.error.message : null)}
        />
      )}
      {showRecipe && (
        <section className="detail-pane">
          {selected ? (
            <RecipeDetail
              key={selected.id}
              recipe={selected}
              narrow={narrow}
              editing={editId === selected.id}
              setEditing={on => setEditId(on ? selected.id : null)}
              onBack={() => setShowDetail(false)}
              onDeleted={() => {
                setRemovedIds(ids => new Set(ids).add(selected.id))
                setSelectedId(null)
                setEditId(null)
                setShowDetail(false)
              }}
            />
          ) : (
            <div className="empty-state">
              <span className="tile butter big" aria-hidden="true">🍳</span>
              <p>{loading ? "Loading recipes…" : "Pick a recipe, or add your first one."}</p>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

/* ---------- library ---------- */

function Library(props: {
  recipes: Recipe[]
  loading: boolean
  selectedId: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  creating: boolean
  error: string | null
}) {
  const { recipes, loading, selectedId, onSelect, onAdd, creating, error } = props
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState<Filter>("all")

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = recipes.filter(
      r => !q || r.name.toLowerCase().includes(q) || r.ingredients.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)
    )
    if (filter === "favorites") list = list.filter(r => r.favoriteAvailable && r.favorite)
    if (filter === "untried") list = list.filter(r => r.timesCooked === 0)
    if (filter === "top") list = list.filter(r => r.rating > 0)
    const byName = (a: Recipe, b: Recipe) => (a.name || "\uffff").localeCompare(b.name || "\uffff")
    return [...list].sort((a, b) =>
      filter === "newest" ? (Date.parse(b.createdTime ?? "") || 0) - (Date.parse(a.createdTime ?? "") || 0) || byName(a, b)
        : filter === "most" ? b.timesCooked - a.timesCooked || byName(a, b)
        : filter === "top" ? b.rating - a.rating || byName(a, b)
          : byName(a, b)
    )
  }, [recipes, search, filter])

  const chips: [Filter, string][] = [["all", "All"], ["newest", "Newest"], ["favorites", "Favorites"], ["most", "Most cooked"], ["top", "Top rated"], ["untried", "Untried"]]

  return (
    <aside className="library" aria-label="keb’s cookbook">
      <header className="lib-head">
        <div>
          <h1>keb’s cookbook</h1>
        </div>
        <button className="btn accent new-recipe" onClick={onAdd} disabled={creating}
          aria-label={creating ? "Adding recipe…" : "New recipe"} title={creating ? "Adding recipe…" : "New recipe"}>
          {Icon.plus}
        </button>
      </header>

      <label className="search">
        {Icon.search}
        <input
          type="search"
          placeholder="Search recipes or ingredients"
          aria-label="Search recipes or ingredients"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </label>

      <div className="chips" role="group" aria-label="Filter recipes">
        {chips.map(([k, label]) => (
          <button key={k} className={filter === k ? "chip on" : "chip"} aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      <ul className="cards" aria-busy={loading}>
        {loading && <li className="muted pad">Loading recipes…</li>}
        {!loading && shown.length === 0 && (
          <li className="muted pad">{recipes.length === 0 ? "No recipes yet. Add your first one." : "No recipes match."}</li>
        )}
        {shown.map(r => {
          const meta = metaParts(r)
          return (
            <li key={r.id}>
              <button
                className={r.id === selectedId ? "card active" : "card"}
                aria-current={r.id === selectedId || undefined}
                onClick={() => onSelect(r.id)}
              >
                <HdrTile tint={tintFor(r.id + r.name)} emoji={emojiFor(r)} />
                <span className="card-main">
                  <span className="card-title">{r.name || "Untitled"}</span>
                  {meta.length > 0 && <span className="card-meta">{meta.join(" · ")}</span>}
                </span>
                {(r.timesCooked > 0 || r.favorite) && (
                  <span className="card-badges">
                    {r.timesCooked > 0 && <span className="card-cooked" role="img" aria-label="Cooked" title="Cooked"><HdrCookedBackground />{Icon.check}</span>}
                    {r.favorite && <span className="card-cooked card-favorite" role="img" aria-label="Favorite" title="Favorite"><HdrFavoriteBackground />{Icon.heart}</span>}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>

    </aside>
  )
}

/* Checkmarks live on each recipe, not in transient panel state. Writes are
   serialized per recipe so fast taps cannot overwrite one another. */
type Checks = { ingredients: string[]; steps: string[] }
type CheckManager = { value: Checks; page: Page; saving: boolean; error: string | null; waitingFor: string | null; listeners: Set<() => void> }
const checkManagers = new Map<string, CheckManager>()
function parseChecks(raw: string): Checks {
  try {
    const data = JSON.parse(raw)
    if (Array.isArray(data.ingredients) && Array.isArray(data.steps)) return {
      ingredients: data.ingredients.filter((x: unknown) => typeof x === "string"),
      steps: data.steps.filter((x: unknown) => typeof x === "string"),
    }
  } catch { /* new recipes have no checkmarks */ }
  return { ingredients: [], steps: [] }
}
function encodeChecks(value: Checks) { return JSON.stringify(value) }
function notifyChecks(m: CheckManager) { m.listeners.forEach(fn => fn()) }
async function flushChecks(m: CheckManager) {
  if (m.saving) return
  m.saving = true
  m.error = null
  notifyChecks(m)
  while (true) {
    const sent = encodeChecks(m.value)
    try {
      const result = await m.page.updateByKey({ properties: { checklist: rt(sent) } })
      if (result.status === "error") throw new Error(result.error.message)
    } catch (e) {
      m.saving = false
      m.error = e instanceof Error ? e.message : "Could not save checkmarks"
      notifyChecks(m)
      return
    }
    m.waitingFor = sent
    if (sent === encodeChecks(m.value)) break
  }
  m.saving = false
  notifyChecks(m)
}
function useChecks(recipe: Recipe) {
  const [, refresh] = useState(0)
  let m = checkManagers.get(recipe.id)
  if (!m) {
    m = { value: parseChecks(recipe.checklist), page: recipe.page, saving: false, error: null, waitingFor: null, listeners: new Set() }
    checkManagers.set(recipe.id, m)
  }
  const manager = m
  manager.page = recipe.page
  useEffect(() => {
    const listener = () => refresh(n => n + 1)
    manager.listeners.add(listener)
    return () => { manager.listeners.delete(listener) }
  }, [manager])
  useEffect(() => {
    if (manager.saving || manager.error) return
    if (manager.waitingFor !== null && recipe.checklist !== manager.waitingFor) return
    manager.waitingFor = null
    const next = parseChecks(recipe.checklist)
    if (encodeChecks(next) !== encodeChecks(manager.value)) {
      manager.value = next
      notifyChecks(manager)
    }
  }, [manager, recipe.checklist, manager.saving, manager.error])
  function toggle(section: keyof Checks, key: string) {
    if (!recipe.checklistAvailable) return
    const selected = new Set(manager.value[section])
    if (selected.has(key)) selected.delete(key); else selected.add(key)
    manager.value = { ...manager.value, [section]: [...selected] }
    notifyChecks(manager)
    void flushChecks(manager)
  }
  function reset() {
    if (!recipe.checklistAvailable) return
    if (!manager.value.ingredients.length && !manager.value.steps.length) return
    manager.value = { ingredients: [], steps: [] }
    notifyChecks(manager)
    void flushChecks(manager)
  }
  return { manager, toggle, reset, retry: () => void flushChecks(manager) }
}
// A content-based key survives insertions and reordering; the occurrence suffix
// distinguishes duplicate items without coupling other checkmarks to positions.
function itemKeys(items: (ReturnType<typeof parseIngredients>[number] | ReturnType<typeof parseSteps>[number])[]) {
  const occurrences = new Map<string, number>()
  return items.map(item => {
    if (item.kind === "header") return ""
    const text = item.kind === "item" ? JSON.stringify([item.amount, item.name]) : item.text
    const n = occurrences.get(text) ?? 0
    occurrences.set(text, n + 1)
    return JSON.stringify([text, n])
  })
}

/* ---------- recipe detail ---------- */

type Tab = "ingredients" | "steps" | "log" | "notes"

function RecipeDetail(props: {
  recipe: Recipe
  narrow: boolean
  editing: boolean
  setEditing: (on: boolean) => void
  onBack: () => void
  onDeleted: () => void
}) {
  const { recipe, narrow, editing, setEditing, onBack, onDeleted } = props
  const [tab, setTab] = useState<Tab>("ingredients")
  const [scale, setScale] = useState(1)
  const checks = useChecks(recipe)
  const [count, setCount] = useState(recipe.timesCooked)
  const [rating, setRating] = useState(recipe.rating)
  const [favorite, setFavorite] = useState(recipe.favorite)
  const [favoriteSaving, setFavoriteSaving] = useState(false)
  const [favoriteError, setFavoriteError] = useState<string | null>(null)
  const [hover, setHover] = useState(0)
  const [logging, setLogging] = useState(false)
  const [status, setStatus] = useState<{ saving: boolean; error: string | null }>({ saving: false, error: null })
  const recipeRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const element = recipeRef.current
    if (!element || !narrow || editing || logging || tab === "notes") return
    let start: { id: number; x: number; y: number; time: number } | null = null
    let claimed = false
    function onStart(event: TouchEvent) {
      start = null
      claimed = false
      // Protect drafts, text selection, and the horizontally scrollable tabs.
      if (element!.querySelector(".log.open") || event.touches.length !== 1) return
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], .tabs")) return
      const touch = event.touches[0]
      start = { id: touch.identifier, x: touch.clientX, y: touch.clientY, time: Date.now() }
    }
    function onMove(event: TouchEvent) {
      if (!start || event.touches.length !== 1) { start = null; return }
      const touch = Array.from(event.touches).find(t => t.identifier === start!.id)
      if (!touch) { start = null; return }
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      if (Date.now() - start.time >= 1500) { start = null; return }
      if (!claimed && dx <= -12 && Math.abs(dx) > Math.abs(dy) * 1.5) claimed = true
      if (!claimed) return
      // An active listener can stop the browser's default horizontal gesture.
      // Navigate during movement rather than waiting for a potentially lost touchend.
      if (event.cancelable) event.preventDefault()
      event.stopPropagation()
      if (dx <= -50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        start = null
        onBack()
      }
    }
    function clear() { start = null; claimed = false }
    element.addEventListener("touchstart", onStart, { passive: true })
    element.addEventListener("touchmove", onMove, { passive: false })
    element.addEventListener("touchend", clear)
    element.addEventListener("touchcancel", clear)
    return () => {
      element.removeEventListener("touchstart", onStart)
      element.removeEventListener("touchmove", onMove)
      element.removeEventListener("touchend", clear)
      element.removeEventListener("touchcancel", clear)
    }
  }, [narrow, editing, logging, tab, onBack])

  useEffect(() => setCount(recipe.timesCooked), [recipe.timesCooked])
  useEffect(() => setRating(recipe.rating), [recipe.rating])
  useEffect(() => setFavorite(recipe.favorite), [recipe.favorite])
  useEffect(() => setScale(1), [recipe.id])

  const logResult = useQuerySubscription(
    cookLogSource.createQuery({
      filter: { key: "recipe", relation: { contains: recipe.page } },
      sorts: [{ key: "date", direction: "descending" }],
    }),
    { limit: 200 }
  )
  const entries: LogEntry[] = logResult.items.map(row => {
    const d = row.data.getPropertyByKey("date")
    return {
      id: row.page.target.pageId,
      page: row.page,
      date: d && !d.restricted && d.type === "date" && d.date ? d.date.start : "",
      notes: readText(row.data, "notes"),
      adjustments: readText(row.data, "adjustments"),
      richFields: Object.fromEntries(["notes", "adjustments"].map(k => [k, hasRichFormatting(row.data, k)])),
    }
  })
  const lastCooked = entries.find(e => e.date)?.date

  const ingredients = parseIngredients(recipe.ingredients)
  const steps = parseSteps(recipe.steps)
  const ingCount = ingredients.filter(i => i.kind === "item").length
  const stepCount = steps.filter(s => s.kind === "step").length

  async function save(properties: Writes) {
    if (properties?.notes && recipe.richFields.notes) {
      setStatus({ saving: false, error: "These notes contain formatting or links. Edit them in Notion to preserve that content." })
      return false
    }
    setStatus({ saving: true, error: null })
    const res = await recipe.page.updateByKey({ properties })
    setStatus({ saving: false, error: res.status === "error" ? res.error.message : null })
    return res.status === "success"
  }

  function setCooked(next: number) {
    next = Math.max(0, next)
    setCount(next)
    return save({ timesCooked: { type: "number", number: next } })
  }

  async function toggleFavorite() {
    if (!recipe.favoriteAvailable || favoriteSaving) return
    const previous = favorite
    const next = !previous
    setFavorite(next)
    setFavoriteSaving(true)
    setFavoriteError(null)
    try {
      const result = await recipe.page.updateByKey({ properties: { favorite: { type: "checkbox", checkbox: next } } })
      if (result.status === "error") { setFavorite(previous); setFavoriteError(result.error.message) }
    } catch (error) {
      setFavorite(previous)
      setFavoriteError(error instanceof Error ? error.message : "Please try again.")
    } finally { setFavoriteSaving(false) }
  }

  function rate(n: number) {
    const next = n === rating ? 0 : n
    setRating(next)
    void save({ rating: { type: "number", number: next } })
  }

  if (editing) {
    return <EditRecipe recipe={recipe} narrow={narrow} onDone={() => setEditing(false)} onBack={onBack} onDeleted={onDeleted} />
  }

  const meta = metaParts(recipe)
  if (recipe.servings) meta.push(`Serves ${formatQuantity(recipe.servings * scale, true)}${scale !== 1 ? ` (${formatFactor(scale)}×)` : ""}`)
  const shown = hover || rating

  return (
    <article className="recipe" ref={recipeRef}>
      <div className="topbar">
        {narrow ? (
          <button className="icon-btn" onClick={onBack} aria-label="Back to recipes">{Icon.back}</button>
        ) : <span />}
        <span className="save-state" role="status">
          {favoriteError ? <span className="error">Favorite not saved: {favoriteError}</span> : checks.manager.error ? <span className="error">Checkmarks not saved: {checks.manager.error} <button className="text-btn" onClick={checks.retry}>Retry</button></span> : !recipe.checklistAvailable ? <span className="error">Checkmarks unavailable: checklist property is not accessible.</span> : status.error ? <span className="error">{status.error}</span> : status.saving || checks.manager.saving || favoriteSaving ? "Saving…" : ""}
        </span>
        <div className="cook-group" title={lastCooked ? `Last cooked ${formatDate(lastCooked, false)}` : "Not cooked yet"}>
          <button className="cook-step" aria-label="Decrease times cooked" disabled={count <= 0} onClick={() => void setCooked(count - 1)}>{Icon.minus}</button>
          <span className="cook-count" aria-live="polite" aria-label={`Cooked ${count} times`}>{count}×</span>
          <button className="cook-step" aria-label="Log cook" title="Log a cook" aria-expanded={logging} onClick={() => setLogging(true)}>{Icon.check}</button>
        </div>
        <button
          className="icon-btn"
          onClick={checks.reset}
          disabled={!recipe.checklistAvailable || (!checks.manager.value.ingredients.length && !checks.manager.value.steps.length)}
          aria-label="Reset checkmarks"
          title="Uncheck everything"
        >{Icon.reset}</button>
        <button className="text-btn" onClick={() => void openPage(recipe.page, { mode: "side_peek" })}>
          {Icon.open}<span>Page</span>
        </button>
        <button className="text-btn" onClick={() => setEditing(true)}>{Icon.edit}<span>Edit</span></button>
      </div>

      {meta.length > 0 && <p className="eyebrow">{meta.join(" · ")}</p>}
      <h2 className="recipe-title">{recipe.name || "Untitled"}</h2>

      <div className="rating-row">
        <button className={`favorite-toggle${favorite ? " on" : ""}`} aria-label={favorite ? "Remove from favorites" : "Add to favorites"} aria-pressed={favorite} title={!recipe.favoriteAvailable ? "Favorite property unavailable" : favorite ? "Remove from favorites" : "Add to favorites"} disabled={!recipe.favoriteAvailable || favoriteSaving} onClick={() => void toggleFavorite()}>{Icon.heart}</button>
        <div className="stars-input" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
          {[1, 2, 3, 4, 5].map(n => (
            <button
              key={n}
              role="radio"
              aria-checked={rating === n}
              aria-label={`${n} star${n > 1 ? "s" : ""}, ${RATING_LABELS[n]}`}
              className={n <= shown ? "on" : ""}
              onMouseEnter={() => setHover(n)}
              onClick={() => rate(n)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.2 2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.7l-5.4 3 1.2-6-4.5-4.2 6.1-.7Z" /></svg>
            </button>
          ))}
        </div>
      </div>

      {logging && (
        <LogSheet
          recipe={recipe}
          number={count + 1}
          onCancel={() => setLogging(false)}
          onSaved={async () => {
            setLogging(false)
            setTab("log")
            await setCooked(count + 1)
          }}
        />
      )}

      <div className="tabs" role="tablist" aria-label="Recipe sections">
        {([
          ["ingredients", "Ingredients", ingCount],
          ["steps", "Steps", stepCount],
          ["log", narrow ? "Log" : "Cook log", entries.length],
          ["notes", "Notes", null],
        ] as [Tab, string, number | null][]).map(([k, label, n]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "tab on" : "tab"} onClick={() => setTab(k)}>
            {label}
            {n ? <span className="tab-n">{n}</span> : null}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="panel">
        {tab === "ingredients" && (
          <IngredientsPanel items={ingredients} scale={scale} onScale={setScale} done={checks.manager.value.ingredients} onToggle={key => checks.toggle("ingredients", key)} disabled={!recipe.checklistAvailable} onEdit={() => setEditing(true)} />
        )}
        {tab === "steps" && <StepsPanel items={steps} done={checks.manager.value.steps} onToggle={key => checks.toggle("steps", key)} disabled={!recipe.checklistAvailable} onEdit={() => setEditing(true)} />}
        {tab === "log" && (
          <CookLogPanel entries={entries} loading={logResult.status === "loading" && entries.length === 0} onLog={() => setLogging(true)} />
        )}
        {tab === "notes" && <NotesPanel value={recipe.notes} onSave={text => save({ notes: rt(text) })} />}
      </div>
    </article>
  )
}

function Empty({ children, action, onAction }: { children: ReactNode; action: string; onAction: () => void }) {
  return (
    <div className="panel-empty">
      <p>{children}</p>
      <button className="btn outline" onClick={onAction}>{action}</button>
    </div>
  )
}

const SCALE_PRESETS = [0.5, 1, 2, 3]

function ScaleBar({ scale, onScale }: { scale: number; onScale: (n: number) => void }) {
  const custom = !SCALE_PRESETS.includes(scale)
  const [text, setText] = useState(custom ? String(scale) : "")
  useEffect(() => { if (!SCALE_PRESETS.includes(scale)) setText(String(scale)); else setText("") }, [scale])
  function commit(v: string) {
    const n = parseFloat(v.replace(",", "."))
    if (isFinite(n) && n > 0 && n <= 100) onScale(Math.round(n * 1000) / 1000)
    else if (!v.trim()) onScale(1)
    else setText(custom ? String(scale) : "")
  }
  return (
    <div className="scale-bar" role="group" aria-label="Scale ingredients">
      <span className="scale-label">Scale</span>
      <div className="scale-opts">
        {SCALE_PRESETS.map(n => (
          <button key={n} className={scale === n ? "scale-chip on" : "scale-chip"} aria-pressed={scale === n} onClick={() => onScale(n)}>
            {formatFactor(n)}×
          </button>
        ))}
        <label className={custom ? "scale-custom on" : "scale-custom"}>
          <span aria-hidden="true">×</span>
          <input
            inputMode="decimal"
            aria-label="Custom multiplier"
            placeholder="1.5"
            value={text}
            onChange={e => setText(e.target.value.replace(/[^\d.,]/g, ""))}
            onBlur={e => commit(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") commit((e.target as HTMLInputElement).value) }}
          />
        </label>
      </div>
    </div>
  )
}

function IngredientsPanel({ items, scale, onScale, done, onToggle, disabled, onEdit }: { items: ReturnType<typeof parseIngredients>; scale: number; onScale: (n: number) => void; done: string[]; onToggle: (key: string) => void; disabled: boolean; onEdit: () => void }) {
  const keys = itemKeys(items)
  if (items.length === 0) return <Empty action="Add ingredients" onAction={onEdit}>No ingredients yet.</Empty>
  return (
    <>
      <ScaleBar scale={scale} onScale={onScale} />
      <ul className="ing-list">
        {items.map((it, i) =>
          it.kind === "header" ? (
            <li key={i} className={it.text ? "list-header section" : "list-divider"} aria-hidden={!it.text || undefined}>{it.text}</li>
          ) : (
            <li key={i}>
              <button className={done.includes(keys[i]) ? "ing done" : "ing"} aria-pressed={done.includes(keys[i])} disabled={disabled} onClick={() => onToggle(keys[i])}>
                <span className="check">{done.includes(keys[i]) && Icon.check}</span>
                <span className={scale !== 1 && scaleAmount(it.amount, scale) !== it.amount ? "ing-amount scaled" : "ing-amount"}>{scaleAmount(it.amount, scale)}</span>
                <span className="ing-name">{it.name}</span>
              </button>
            </li>
          )
        )}
      </ul>
      {scale !== 1 && <p className="hint">Amounts shown at {formatFactor(scale)}× — your saved recipe isn’t changed.</p>}
    </>
  )
}

function StepsPanel({ items, done, onToggle, disabled, onEdit }: { items: ReturnType<typeof parseSteps>; done: string[]; onToggle: (key: string) => void; disabled: boolean; onEdit: () => void }) {
  const keys = itemKeys(items)
  if (items.length === 0) return <Empty action="Add steps" onAction={onEdit}>No steps yet. Paste instructions in any format.</Empty>
  let n = 0
  return (
    <>
      <ol className="step-list">
        {items.map((it, i) => {
          if (it.kind === "header") return <li key={i} className="list-header">{it.text}</li>
          n += 1
          const isDone = done.includes(keys[i])
          return (
            <li key={i} className={isDone ? "step done" : "step"}>
              <button
                className="step-num"
                aria-pressed={isDone}
                aria-label={`Step ${n}${isDone ? ", done" : ""}`}
                disabled={disabled}
                onClick={() => onToggle(keys[i])}
              >
                {isDone ? Icon.check : n}
              </button>
              <p>{it.text}</p>
            </li>
          )
        })}
      </ol>
      <p className="hint">Tap a step number to mark it done. Your checkmarks are saved.</p>
    </>
  )
}

function NotesPanel({ value, onSave }: { value: string; onSave: (t: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(value)
  const [saved, setSaved] = useState(false)
  useEffect(() => setDraft(value), [value])
  const dirty = draft !== value
  return (
    <div className="notes-panel">
      <textarea
        className="input area"
        rows={7}
        value={draft}
        aria-label="Recipe notes"
        placeholder="Where it came from, serving ideas, substitutions…"
        onChange={e => { setDraft(e.target.value); setSaved(false) }}
      />
      <div className="row-end">
        <span className="hint inline">{saved && !dirty ? "Saved" : "General notes about this recipe"}</span>
        <button className="btn dark" disabled={!dirty} onClick={async () => setSaved(await onSave(draft))}>Save notes</button>
      </div>
    </div>
  )
}

/* ---------- cook log ---------- */

function LogSheet({ recipe, number, onCancel, onSaved }: { recipe: Recipe; number: number; onCancel: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(today())
  const [notes, setNotes] = useState("")
  const [adjustments, setAdjustments] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    setSaving(true)
    setError(null)
    const created = await createPage({
      parent: cookLogSource,
      properties: {
        name: { type: "title", title: textEntries(`${recipe.name || "Recipe"} · ${formatDate(date)}`) },
        date: { type: "date", date: date ? { start: date } : null },
        recipe: { type: "relation", relation: [recipe.page] },
        ...(notes.trim() ? { notes: rt(notes) } : {}),
        ...(adjustments.trim() ? { adjustments: rt(adjustments) } : {}),
      },
    })
    setSaving(false)
    if (created.status === "error") return setError(created.error.message)
    onSaved()
  }

  return (
    <section className="sheet" aria-label={`Log cook number ${number}`}>
      <span className="grabber" aria-hidden="true" />
      <h3>Log cook #{number}</h3>
      <p className="sheet-sub">{recipe.name || "Untitled"} · notes stay with this cook in the log.</p>
      <label className="field">
        <span>Date</span>
        <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} />
      </label>
      <label className="field">
        <span>Notes on this cook</span>
        <textarea className="input area" rows={3} value={notes} placeholder="How did it turn out?" onChange={e => setNotes(e.target.value)} />
      </label>
      <label className="field">
        <span>Adjustments for next time</span>
        <textarea className="input area" rows={2} value={adjustments} placeholder="Less salt, bake 5 minutes longer…" onChange={e => setAdjustments(e.target.value)} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="sheet-actions">
        <button className="btn outline" onClick={onCancel}>Cancel</button>
        <button className="btn accent grow" onClick={() => void submit()} disabled={saving}>{saving ? "Saving…" : "Save cook"}</button>
      </div>
    </section>
  )
}

function CookLogPanel({ entries, loading, onLog }: { entries: LogEntry[]; loading: boolean; onLog: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  if (loading) return <p className="muted pad">Loading cook log…</p>
  if (entries.length === 0) return <Empty action="Log a cook" onAction={onLog}>No cooks logged yet.</Empty>
  const next = entries.find(e => e.adjustments.trim())
  return (
    <>
      {next && (
        <div className="next-time">
          <span className="eyebrow">Next time · from {formatDate(next.date, false)}</span>
          <p>{next.adjustments}</p>
        </div>
      )}
      <ul className="log-list">
        {entries.map((e, i) => (
          <LogItem
            key={e.id}
            entry={e}
            number={entries.length - i}
            open={openId === e.id}
            onToggle={() => setOpenId(openId === e.id ? null : e.id)}
          />
        ))}
      </ul>
    </>
  )
}

function LogItem({ entry, number, open, onToggle }: { entry: LogEntry; number: number; open: boolean; onToggle: () => void }) {
  const [date, setDate] = useState(entry.date.slice(0, 10))
  const [notes, setNotes] = useState(entry.notes)
  const [adjustments, setAdjustments] = useState(entry.adjustments)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setDate(entry.date.slice(0, 10))
      setNotes(entry.notes)
      setAdjustments(entry.adjustments)
    }
  }, [entry, open])

  const dirty = date !== entry.date.slice(0, 10) || notes !== entry.notes || adjustments !== entry.adjustments

  async function save() {
    setSaving(true)
    setError(null)
    if ((notes !== entry.notes && entry.richFields.notes) || (adjustments !== entry.adjustments && entry.richFields.adjustments)) {
      setSaving(false); setError("This entry contains formatting or links. Edit it in Notion to preserve that content."); return
    }
    const res = await entry.page.updateByKey({
      properties: {
        ...(date !== entry.date.slice(0, 10) ? { date: { type: "date" as const, date: date ? { start: date } : null } } : {}),
        ...(notes !== entry.notes ? { notes: rt(notes) } : {}),
        ...(adjustments !== entry.adjustments ? { adjustments: rt(adjustments) } : {}),
      },
    })
    setSaving(false)
    if (res.status === "error") return setError(res.error.message)
    onToggle()
  }

  return (
    <li className={open ? "log open" : "log"}>
      <button className="log-head" aria-expanded={open} onClick={onToggle}>
        <span className="log-no">#{number}</span>
        <span className="log-text">
          <span className="log-date">{formatDate(entry.date)}</span>
          {!open && (
            <span className="log-preview">{entry.notes.trim() || entry.adjustments.trim() || "No notes"}</span>
          )}
        </span>
        <span className="chev" aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="log-body">
          <label className="field">
            <span>Date</span>
            <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} />
          </label>
          <label className="field">
            <span>Notes on this cook</span>
            <textarea className="input area" rows={3} value={notes} onChange={e => setNotes(e.target.value)} />
          </label>
          <label className="field">
            <span>Adjustments for next time</span>
            <textarea className="input area" rows={2} value={adjustments} onChange={e => setAdjustments(e.target.value)} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="row-end">
            <button className="text-btn" onClick={() => void openPage(entry.page, { mode: "side_peek" })}>{Icon.open}<span>Open page</span></button>
            <span className="grow" />
            <button className="btn outline sm" onClick={onToggle}>Close</button>
            <button className="btn dark sm" disabled={!dirty || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
    </li>
  )
}

/* ---------- edit ---------- */

function EditRecipe({ recipe, narrow, onDone, onBack, onDeleted }: { recipe: Recipe; narrow: boolean; onDone: () => void; onBack: () => void; onDeleted: () => void }) {
  const [name, setName] = useState(recipe.name)
  const [category, setCategory] = useState(recipe.category)
  const [time, setTime] = useState(recipe.timeMinutes?.toString() ?? "")
  const [servings, setServings] = useState(recipe.servings?.toString() ?? "")
  const [ingredients, setIngredients] = useState(recipe.ingredients)
  const [steps, setSteps] = useState(recipe.steps)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const stepPreview = parseSteps(steps).filter(s => s.kind === "step").length
  const ingPreview = parseIngredients(ingredients).filter(s => s.kind === "item").length
  const num = (v: string) => {
    const n = Number(v)
    return v.trim() && Number.isFinite(n) && n >= 0 ? n : null
  }

  async function submit() {
    setSaving(true)
    setError(null)
    const changes = { name: name.trim(), category: category.trim(), ingredients, steps }
    if ((Object.keys(changes) as (keyof typeof changes)[]).some(k => changes[k] !== recipe[k] && recipe.richFields[k])) {
      setSaving(false); setError("A changed field contains formatting or links. Edit it in Notion to preserve that content."); return
    }
    const res = await recipe.page.updateByKey({
      properties: {
        ...(changes.name !== recipe.name ? { name: { type: "title" as const, title: textEntries(changes.name) } } : {}),
        ...(changes.category !== recipe.category ? { category: rt(changes.category) } : {}),
        ...(num(time) !== recipe.timeMinutes ? { timeMinutes: { type: "number" as const, number: num(time) } } : {}),
        ...(num(servings) !== recipe.servings ? { servings: { type: "number" as const, number: num(servings) } } : {}),
        ...(ingredients !== recipe.ingredients ? { ingredients: rt(ingredients) } : {}),
        ...(steps !== recipe.steps ? { steps: rt(steps) } : {}),
      },
    })
    setSaving(false)
    if (res.status === "error") return setError(res.error.message)
    onDone()
  }

  async function deleteRecipe() {
    setSaving(true)
    setError(null)
    try {
      const result = await recipe.page.archive()
      if (result.status === "error") throw new Error(result.error.message)
      onDeleted()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not archive recipe")
      setSaving(false)
    }
  }

  return (
    <article className="recipe edit">
      <div className="topbar">
        {narrow ? <button className="icon-btn" onClick={onBack} aria-label="Back to recipes">{Icon.back}</button> : <span />}
        <span className="save-state" />
        <button className="btn outline sm" onClick={onDone}>Cancel</button>
        <button className="btn accent sm" onClick={() => void submit()} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
      </div>
      <p className="eyebrow">Edit recipe</p>
      <div className="delete-recipe">
        {!confirmDelete ? (
          <button className="btn danger sm" onClick={() => setConfirmDelete(true)} disabled={saving}>Delete recipe</button>
        ) : (
          <div className="delete-confirm" role="group" aria-label="Confirm recipe deletion">
            <p>Archive {recipe.name || "this recipe"} and remove it from the cookbook? Unsaved edits will be lost. Cook log entries will remain.</p>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="delete-actions">
              <button className="btn outline sm" onClick={() => setConfirmDelete(false)} disabled={saving}>Keep recipe</button>
              <button className="btn danger sm" onClick={() => void deleteRecipe()} disabled={saving}>{saving ? "Archiving…" : "Archive recipe"}</button>
            </div>
          </div>
        )}
      </div>
      <input className="title-input" value={name} placeholder="Recipe name" aria-label="Recipe name" onChange={e => setName(e.target.value)} />

      <div className="meta-grid">
        <label className="field">
          <span>Category</span>
          <input className="input" value={category} placeholder="Pasta" onChange={e => setCategory(e.target.value)} />
        </label>
        <label className="field">
          <span>Time (min)</span>
          <input className="input" inputMode="numeric" value={time} placeholder="25" onChange={e => setTime(e.target.value.replace(/[^\d]/g, ""))} />
        </label>
        <label className="field">
          <span>Serves</span>
          <input className="input" inputMode="numeric" value={servings} placeholder="4" onChange={e => setServings(e.target.value.replace(/[^\d]/g, ""))} />
        </label>
      </div>

      <label className="field">
        <span>Ingredients <em>{ingPreview ? `· ${ingPreview} found` : ""}</em></span>
        <textarea
          className="input area mono-ish"
          rows={Math.min(14, Math.max(6, ingredients.split("\n").length + 1))}
          value={ingredients}
          placeholder={"400 g spaghetti\n4 cloves garlic, thinly sliced\n1 lemon, zest and juice\nSalt and pepper, to taste"}
          onChange={e => setIngredients(e.target.value)}
        />
        <small>One per line, amount first. Lines ending in “:” become section headings.</small>
      </label>

      <label className="field">
        <span>Steps <em>{stepPreview ? `· ${stepPreview} step${stepPreview > 1 ? "s" : ""} detected` : ""}</em></span>
        <textarea
          className="input area"
          rows={Math.min(18, Math.max(8, steps.split("\n").length + 2))}
          value={steps}
          placeholder={"Paste instructions as-is.\n\nUse one step per line, or paragraphs separated by a blank line — numbering like “1.” or “Step 1” is cleaned up automatically."}
          onChange={e => setSteps(e.target.value)}
        />
        <small>One step per line, or paste paragraphs with a blank line between steps.</small>
      </label>
      {error && !confirmDelete && <p className="error" role="alert">{error}</p>}
    </article>
  )
}
