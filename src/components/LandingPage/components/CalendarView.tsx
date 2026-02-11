import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, PencilLine, Plus, Search, Star, X } from 'lucide-react'
import type { LocalFolderEntry } from '@/types'

type ReminderCategory = 'event' | 'holiday'
type CalendarEventType = 'event' | 'holiday' | 'created' | 'modified'
type CalendarViewMode = 'day' | 'week' | 'month' | 'year'

interface ReminderItem {
  id: string
  text: string
  createdAt: number
  category: ReminderCategory
}

interface CalendarEvent {
  id: string
  text: string
  searchText: string
  type: CalendarEventType
  filePath?: string
}

interface EventTotals {
  total: number
  created: number
  modified: number
  reminders: number
  holidays: number
}

interface MonthSummary {
  total: number
  created: number
  modified: number
  reminders: number
  holidays: number
  activeDays: number
  busiestDateKey: string | null
  busiestCount: number
}

interface CalendarViewProps {
  files: LocalFolderEntry[]
  onOpenFile?: (item: LocalFolderEntry) => void
}

const REMINDER_STORAGE_KEY = 'pdfviewer.calendar.reminders.v1'
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAY_COMPACT_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const DENSE_DAY_THRESHOLD = 6
const MONTH_SCROLL_PANEL_COUNT = 5
const MONTH_SCROLL_CENTER_INDEX = Math.floor(MONTH_SCROLL_PANEL_COUNT / 2)
const YEAR_SCROLL_PANEL_COUNT = 5
const YEAR_SCROLL_CENTER_INDEX = Math.floor(YEAR_SCROLL_PANEL_COUNT / 2)
const YEAR_SCROLL_TRIGGER_RATIO = 0.58
const YEAR_SCROLL_GESTURE_RESET_MS = 220
const DEFAULT_TIME_SCROLL_HOUR = 8
const HOUR_LABELS = Array.from({ length: 24 }, (_, hour) => {
  if (hour === 0) return '12 AM'
  if (hour < 12) return `${hour} AM`
  if (hour === 12) return '12 PM'
  return `${hour - 12} PM`
})
const EVENT_TYPE_ORDER: Record<CalendarEventType, number> = {
  holiday: 0,
  event: 1,
  created: 2,
  modified: 3
}

function toDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

function sameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

function addDays(date: Date, amount: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  next.setDate(next.getDate() + amount)
  return next
}

function startOfWeek(date: Date): Date {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  start.setDate(start.getDate() - start.getDay())
  return start
}

function toMonthKey(date: Date): string {
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}`
}

function createMonthGrid(monthDate: Date): Date[] {
  const firstOfMonth = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1)
  const lastOfMonth = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0)

  const gridStart = new Date(firstOfMonth)
  gridStart.setDate(firstOfMonth.getDate() - firstOfMonth.getDay())

  const gridEnd = new Date(lastOfMonth)
  gridEnd.setDate(lastOfMonth.getDate() + (6 - lastOfMonth.getDay()))

  const days: Date[] = []
  const cursor = new Date(gridStart)
  while (cursor <= gridEnd) {
    days.push(new Date(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }
  return days
}

function countEvents(events: CalendarEvent[]): EventTotals {
  const totals: EventTotals = {
    total: events.length,
    created: 0,
    modified: 0,
    reminders: 0,
    holidays: 0
  }
  for (const event of events) {
    if (event.type === 'created') totals.created += 1
    if (event.type === 'modified') totals.modified += 1
    if (event.type === 'event') totals.reminders += 1
    if (event.type === 'holiday') totals.holidays += 1
  }
  return totals
}

function summarizeMonth(monthDate: Date, eventsByDate: Map<string, CalendarEvent[]>): MonthSummary {
  const daysInMonth = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate()
  const summary: MonthSummary = {
    total: 0,
    created: 0,
    modified: 0,
    reminders: 0,
    holidays: 0,
    activeDays: 0,
    busiestDateKey: null,
    busiestCount: 0
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = toDateKey(new Date(monthDate.getFullYear(), monthDate.getMonth(), day))
    const events = eventsByDate.get(key) ?? []
    if (events.length === 0) continue
    const totals = countEvents(events)
    summary.total += totals.total
    summary.created += totals.created
    summary.modified += totals.modified
    summary.reminders += totals.reminders
    summary.holidays += totals.holidays
    summary.activeDays += 1
    if (totals.total > summary.busiestCount) {
      summary.busiestCount = totals.total
      summary.busiestDateKey = key
    }
  }

  return summary
}

function eventTypeLabel(type: CalendarEventType): string {
  if (type === 'created') return 'Created'
  if (type === 'modified') return 'Modified'
  if (type === 'holiday') return 'Holiday'
  return 'Reminder'
}

function buildWeekLabel(start: Date, end: Date): string {
  if (start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()) {
    return `${start.toLocaleDateString([], { month: 'long' })} ${start.getDate()}-${end.getDate()}, ${
      end.getFullYear()
    }`
  }
  if (start.getFullYear() === end.getFullYear()) {
    return `${start.toLocaleDateString([], {
      month: 'short'
    })} ${start.getDate()}-${end.toLocaleDateString([], { month: 'short' })} ${end.getDate()}, ${end.getFullYear()}`
  }
  return `${start.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })} - ${end.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`
}

export const CalendarView: React.FC<CalendarViewProps> = ({ files, onOpenFile }) => {
  const today = useMemo(() => new Date(), [])
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const reminderInputRef = useRef<HTMLInputElement | null>(null)
  const monthScrollRef = useRef<HTMLDivElement | null>(null)
  const monthScrollLockRef = useRef(false)
  const yearScrollRef = useRef<HTMLDivElement | null>(null)
  const yearScrollAdjustingRef = useRef(false)
  const yearStepTimestampRef = useRef(0)
  const yearGestureDirectionRef = useRef<1 | -1 | 0>(0)
  const yearLastScrollTopRef = useRef(0)
  const yearGestureResetTimerRef = useRef<number | null>(null)
  const dayTimeScrollRef = useRef<HTMLDivElement | null>(null)
  const weekTimeScrollRef = useRef<HTMLDivElement | null>(null)

  const [viewMode, setViewMode] = useState<CalendarViewMode>('month')
  const [visibleMonth, setVisibleMonth] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), 1)
  )
  const [selectedDate, setSelectedDate] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), today.getDate())
  )
  const [remindersByDate, setRemindersByDate] = useState<Record<string, ReminderItem[]>>({})
  const [isComposerOpen, setIsComposerOpen] = useState(false)
  const [newReminder, setNewReminder] = useState('')
  const [newReminderCategory, setNewReminderCategory] = useState<ReminderCategory>('event')
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [isDetailDrawerOpen, setIsDetailDrawerOpen] = useState(false)

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(REMINDER_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        const normalized: Record<string, ReminderItem[]> = {}
        for (const [dateKey, items] of Object.entries(parsed)) {
          if (!Array.isArray(items)) continue
          normalized[dateKey] = items
            .filter(item => item && typeof item === 'object')
            .map(item => {
              const next = item as Partial<ReminderItem>
              return {
                id: typeof next.id === 'string' ? next.id : crypto.randomUUID(),
                text: typeof next.text === 'string' ? next.text : '',
                createdAt: typeof next.createdAt === 'number' ? next.createdAt : Date.now(),
                category:
                  next.category === 'holiday' || next.category === 'event'
                    ? next.category
                    : 'event'
              }
            })
            .filter(item => item.text.trim().length > 0)
        }
        setRemindersByDate(normalized)
      }
    } catch (error) {
      console.warn('Failed to parse saved reminders:', error)
    }
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(REMINDER_STORAGE_KEY, JSON.stringify(remindersByDate))
    } catch (error) {
      console.warn('Failed to persist reminders:', error)
    }
  }, [remindersByDate])

  useEffect(() => {
    if (!isSearchOpen) return
    searchInputRef.current?.focus()
  }, [isSearchOpen])

  useEffect(() => {
    if (!isComposerOpen) return
    reminderInputRef.current?.focus()
  }, [isComposerOpen])

  const fileEntries = useMemo(() => files.filter(item => item.type === 'file'), [files])
  const normalizedSearch = searchQuery.trim().toLowerCase()

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>()
    const push = (dateKey: string, event: CalendarEvent) => {
      const existing = map.get(dateKey)
      if (existing) {
        existing.push(event)
      } else {
        map.set(dateKey, [event])
      }
    }

    for (const [dateKey, reminders] of Object.entries(remindersByDate)) {
      for (const reminder of reminders) {
        push(dateKey, {
          id: `reminder-${reminder.id}`,
          text: reminder.text,
          searchText: reminder.text,
          type: reminder.category === 'holiday' ? 'holiday' : 'event'
        })
      }
    }

    const createdSeen = new Set<string>()
    const modifiedSeen = new Set<string>()
    for (const file of fileEntries) {
      const fileTitle = file.title || file.name || 'Untitled'
      if (typeof file.createdAt === 'number' && Number.isFinite(file.createdAt)) {
        const createdDateKey = toDateKey(new Date(file.createdAt))
        const createdDedupeKey = `${createdDateKey}|created|${file.path}`
        if (!createdSeen.has(createdDedupeKey)) {
          createdSeen.add(createdDedupeKey)
          push(createdDateKey, {
            id: `created-${file.path}-${createdDateKey}`,
            text: fileTitle,
            searchText: `created ${fileTitle}`,
            type: 'created',
            filePath: file.path
          })
        }
      }
      if (typeof file.updatedAt === 'number' && Number.isFinite(file.updatedAt)) {
        const modifiedDateKey = toDateKey(new Date(file.updatedAt))
        const modifiedDedupeKey = `${modifiedDateKey}|modified|${file.path}`
        if (!modifiedSeen.has(modifiedDedupeKey)) {
          modifiedSeen.add(modifiedDedupeKey)
          push(modifiedDateKey, {
            id: `modified-${file.path}-${modifiedDateKey}`,
            text: fileTitle,
            searchText: `modified ${fileTitle}`,
            type: 'modified',
            filePath: file.path
          })
        }
      }
    }

    for (const list of map.values()) {
      list.sort((left, right) => {
        const byType = EVENT_TYPE_ORDER[left.type] - EVENT_TYPE_ORDER[right.type]
        if (byType !== 0) return byType
        return left.text.localeCompare(right.text)
      })
    }

    return map
  }, [fileEntries, remindersByDate])

  const activeEventsByDate = useMemo(() => {
    if (!normalizedSearch) return eventsByDate
    const filtered = new Map<string, CalendarEvent[]>()
    for (const [dateKey, events] of eventsByDate.entries()) {
      const next = events.filter(event => event.searchText.toLowerCase().includes(normalizedSearch))
      if (next.length > 0) filtered.set(dateKey, next)
    }
    return filtered
  }, [eventsByDate, normalizedSearch])

  const getEventsForDate = useCallback(
    (date: Date): CalendarEvent[] => activeEventsByDate.get(toDateKey(date)) ?? [],
    [activeEventsByDate]
  )

  const selectedDateKey = toDateKey(selectedDate)
  const selectedReminders = remindersByDate[selectedDateKey] ?? []
  const selectedDateEvents = useMemo(() => getEventsForDate(selectedDate), [getEventsForDate, selectedDate])
  const selectedDateTotals = useMemo(() => countEvents(selectedDateEvents), [selectedDateEvents])
  const weekDays = useMemo(() => {
    const start = startOfWeek(selectedDate)
    return Array.from({ length: 7 }, (_, index) => addDays(start, index))
  }, [selectedDate])

  const visibleYear = visibleMonth.getFullYear()
  const monthPanels = useMemo(
    () =>
      Array.from({ length: MONTH_SCROLL_PANEL_COUNT }, (_, index) => {
        const offset = index - MONTH_SCROLL_CENTER_INDEX
        return new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + offset, 1)
      }),
    [visibleMonth]
  )
  const yearPanels = useMemo(
    () =>
      Array.from({ length: YEAR_SCROLL_PANEL_COUNT }, (_, index) => {
        const offset = index - YEAR_SCROLL_CENTER_INDEX
        return visibleYear + offset
      }),
    [visibleYear]
  )
  const visibleMonthSummary = useMemo(
    () => summarizeMonth(visibleMonth, activeEventsByDate),
    [activeEventsByDate, visibleMonth]
  )

  const stepVisibleMonth = useCallback((step: number) => {
    setVisibleMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + step, 1))
  }, [])

  const stepVisibleYear = useCallback((step: number) => {
    setVisibleMonth(prev => new Date(prev.getFullYear() + step, prev.getMonth(), 1))
    setSelectedDate(prev => new Date(prev.getFullYear() + step, prev.getMonth(), prev.getDate()))
  }, [])

  const stepSelectedDate = useCallback((step: number) => {
    setSelectedDate(prev => {
      const next = addDays(prev, step)
      setVisibleMonth(new Date(next.getFullYear(), next.getMonth(), 1))
      return next
    })
  }, [])

  const handleToday = () => {
    const next = new Date()
    setSelectedDate(next)
    setVisibleMonth(new Date(next.getFullYear(), next.getMonth(), 1))
  }

  const handleSelectDate = (date: Date, openDrawer = false) => {
    const normalized = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    setSelectedDate(normalized)
    if (
      normalized.getFullYear() !== visibleMonth.getFullYear() ||
      normalized.getMonth() !== visibleMonth.getMonth()
    ) {
      setVisibleMonth(new Date(normalized.getFullYear(), normalized.getMonth(), 1))
    }
    if (openDrawer) {
      setIsDetailDrawerOpen(true)
    }
  }

  const handleAddReminder = () => {
    const text = newReminder.trim()
    if (!text) return
    const reminder: ReminderItem = {
      id: crypto.randomUUID(),
      text,
      createdAt: Date.now(),
      category: newReminderCategory
    }
    setRemindersByDate(prev => {
      const next = { ...prev }
      const items = next[selectedDateKey] ?? []
      next[selectedDateKey] = [...items, reminder]
      return next
    })
    setNewReminder('')
    setIsComposerOpen(false)
  }

  const handleRemoveReminder = (dateKey: string, reminderId: string) => {
    setRemindersByDate(prev => {
      const items = prev[dateKey] ?? []
      const nextItems = items.filter(item => item.id !== reminderId)
      const next = { ...prev }
      if (nextItems.length === 0) {
        delete next[dateKey]
      } else {
        next[dateKey] = nextItems
      }
      return next
    })
  }

  const handleToggleSearch = useCallback(() => {
    setIsSearchOpen(prev => {
      const next = !prev
      if (!next) {
        setSearchQuery('')
      }
      return next
    })
  }, [])

  const handleStepPeriod = useCallback(
    (direction: -1 | 1) => {
      if (viewMode === 'month') {
        stepVisibleMonth(direction)
        return
      }
      if (viewMode === 'year') {
        stepVisibleYear(direction)
        return
      }
      stepSelectedDate(viewMode === 'week' ? 7 * direction : direction)
    },
    [stepSelectedDate, stepVisibleMonth, stepVisibleYear, viewMode]
  )

  useEffect(() => {
    if (viewMode !== 'month') return
    const scroller = monthScrollRef.current
    if (!scroller) return
    const rafId = window.requestAnimationFrame(() => {
      const panelHeight = scroller.clientHeight
      if (panelHeight <= 0) return
      scroller.scrollTop = panelHeight * MONTH_SCROLL_CENTER_INDEX
      monthScrollLockRef.current = false
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [viewMode, visibleMonth])

  useEffect(() => {
    if (viewMode !== 'year') return
    const scroller = yearScrollRef.current
    if (!scroller) return
    const rafId = window.requestAnimationFrame(() => {
      const panelHeight = scroller.clientHeight
      if (panelHeight <= 0) return
      scroller.scrollTop = panelHeight * YEAR_SCROLL_CENTER_INDEX
      yearScrollAdjustingRef.current = false
      yearGestureDirectionRef.current = 0
      yearLastScrollTopRef.current = scroller.scrollTop
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [viewMode])

  useEffect(
    () => () => {
      if (yearGestureResetTimerRef.current !== null) {
        window.clearTimeout(yearGestureResetTimerRef.current)
      }
    },
    []
  )

  useEffect(() => {
    if (viewMode !== 'day') return
    const scroller = dayTimeScrollRef.current
    if (!scroller) return
    scroller.scrollTop = DEFAULT_TIME_SCROLL_HOUR * 56
  }, [selectedDateKey, viewMode])

  useEffect(() => {
    if (viewMode !== 'week') return
    const scroller = weekTimeScrollRef.current
    if (!scroller) return
    scroller.scrollTop = DEFAULT_TIME_SCROLL_HOUR * 56
  }, [viewMode, weekDays])

  const handleMonthScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      if (viewMode !== 'month' || monthScrollLockRef.current) return
      const scroller = event.currentTarget
      const panelHeight = scroller.clientHeight
      if (panelHeight <= 0) return
      const topThreshold = panelHeight * (MONTH_SCROLL_CENTER_INDEX - 1.2)
      const bottomThreshold = panelHeight * (MONTH_SCROLL_CENTER_INDEX + 1.2)
      if (scroller.scrollTop <= topThreshold) {
        monthScrollLockRef.current = true
        stepVisibleMonth(-1)
        return
      }
      if (scroller.scrollTop >= bottomThreshold) {
        monthScrollLockRef.current = true
        stepVisibleMonth(1)
      }
    },
    [stepVisibleMonth, viewMode]
  )

  const handleYearScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      if (viewMode !== 'year' || yearScrollAdjustingRef.current) return

      const scroller = event.currentTarget
      const panelHeight = scroller.clientHeight
      if (panelHeight <= 0) return
      const currentTop = scroller.scrollTop
      const delta = currentTop - yearLastScrollTopRef.current
      yearLastScrollTopRef.current = currentTop
      if (Math.abs(delta) < 0.5) return

      const movementDirection: 1 | -1 = delta > 0 ? 1 : -1

      if (yearGestureResetTimerRef.current !== null) {
        window.clearTimeout(yearGestureResetTimerRef.current)
      }
      yearGestureResetTimerRef.current = window.setTimeout(() => {
        yearGestureDirectionRef.current = 0
        yearGestureResetTimerRef.current = null
      }, YEAR_SCROLL_GESTURE_RESET_MS)

      if (yearGestureDirectionRef.current === 0) {
        yearGestureDirectionRef.current = movementDirection
      } else if (yearGestureDirectionRef.current !== movementDirection) {
        return
      }

      const now = window.performance.now()
      if (now - yearStepTimestampRef.current < 160) return

      const centerTop = panelHeight * YEAR_SCROLL_CENTER_INDEX
      const triggerDistance = panelHeight * YEAR_SCROLL_TRIGGER_RATIO

      if (currentTop <= centerTop - triggerDistance && movementDirection < 0) {
        yearScrollAdjustingRef.current = true
        yearStepTimestampRef.current = now
        scroller.scrollTop += panelHeight
        stepVisibleYear(-1)
        window.requestAnimationFrame(() => {
          yearScrollAdjustingRef.current = false
          yearLastScrollTopRef.current = scroller.scrollTop
        })
        return
      }

      if (currentTop >= centerTop + triggerDistance && movementDirection > 0) {
        yearScrollAdjustingRef.current = true
        yearStepTimestampRef.current = now
        scroller.scrollTop -= panelHeight
        stepVisibleYear(1)
        window.requestAnimationFrame(() => {
          yearScrollAdjustingRef.current = false
          yearLastScrollTopRef.current = scroller.scrollTop
        })
      }
    },
    [stepVisibleYear, viewMode]
  )

  const renderEventIcon = (type: CalendarEventType) => {
    if (type === 'holiday') return <Star size={10} aria-hidden />
    if (type === 'created') return <Plus size={10} aria-hidden />
    if (type === 'modified') return <PencilLine size={10} aria-hidden />
    return <span className="calendar-event-dot" aria-hidden />
  }

  const openCalendarEvent = useCallback(
    (calendarEvent: CalendarEvent) => {
      if (!calendarEvent.filePath) return
      const target = files.find(item => item.type === 'file' && item.path === calendarEvent.filePath)
      if (target) onOpenFile?.(target)
    },
    [files, onOpenFile]
  )

  const renderEventPill = (calendarEvent: CalendarEvent, compact = false) => {
    const className = `calendar-event-pill ${calendarEvent.type} ${compact ? 'compact' : ''} ${
      calendarEvent.filePath ? 'clickable' : ''
    }`
    const content = (
      <>
        <span className={`calendar-event-icon ${calendarEvent.type}`}>{renderEventIcon(calendarEvent.type)}</span>
        <span className="calendar-event-text">{calendarEvent.text}</span>
      </>
    )
    if (calendarEvent.filePath) {
      return (
        <button
          key={calendarEvent.id}
          type="button"
          className={className}
          title={`${eventTypeLabel(calendarEvent.type)}: ${calendarEvent.text}`}
          onClick={event => {
            event.stopPropagation()
            openCalendarEvent(calendarEvent)
          }}
        >
          {content}
        </button>
      )
    }
    return (
      <div
        key={calendarEvent.id}
        className={className}
        title={`${eventTypeLabel(calendarEvent.type)}: ${calendarEvent.text}`}
      >
        {content}
      </div>
    )
  }

  const selectedDateLabel = selectedDate.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  })

  const periodTitle = useMemo(() => {
    if (viewMode === 'day' || viewMode === 'week') {
      return visibleMonth.toLocaleDateString([], { month: 'long', year: 'numeric' })
    }
    if (viewMode === 'year') {
      return `${visibleYear}`
    }
    return visibleMonth.toLocaleDateString([], { month: 'long', year: 'numeric' })
  }, [viewMode, visibleMonth, visibleYear])

  const supportsDrawer = viewMode === 'month'
  const showPeriodRow = viewMode === 'month' || viewMode === 'year'
  const isDrawerOpen = supportsDrawer && isDetailDrawerOpen

  useEffect(() => {
    if (!supportsDrawer && isDetailDrawerOpen) {
      setIsDetailDrawerOpen(false)
    }
  }, [isDetailDrawerOpen, supportsDrawer])

  const renderMonthView = () => {
    return (
      <div className="calendar-month-board">
        <div className="calendar-weekdays">
          {WEEKDAY_LABELS.map(label => (
            <div key={label} className="calendar-weekday">
              {label}
            </div>
          ))}
        </div>
        <div className="calendar-month-scroll" onScroll={handleMonthScroll} ref={monthScrollRef}>
          {monthPanels.map(monthDate => {
            const monthDays = createMonthGrid(monthDate)
            const gridRowCount = Math.max(1, Math.ceil(monthDays.length / 7))
            return (
              <section key={toMonthKey(monthDate)} className="calendar-month-panel">
                <div
                  className="calendar-grid"
                  style={{ gridTemplateRows: `repeat(${gridRowCount}, minmax(0, 1fr))` }}
                >
                  {monthDays.map(day => {
                    const dayKey = toDateKey(day)
                    const dayEvents = getEventsForDate(day)
                    const dayTotals = countEvents(dayEvents)
                    const isDense = dayEvents.length >= DENSE_DAY_THRESHOLD
                    const visibleEvents = dayEvents.slice(0, isDense ? 2 : 3)
                    const hiddenCount = Math.max(0, dayEvents.length - visibleEvents.length)
                    const isSelected = sameDay(day, selectedDate)
                    const isCurrentMonth = day.getMonth() === monthDate.getMonth()
                    const isToday = sameDay(day, today)
                    return (
                      <div
                        key={`${toMonthKey(monthDate)}-${dayKey}`}
                        role="button"
                        tabIndex={0}
                        className={`calendar-day-cell ${isCurrentMonth ? '' : 'muted'} ${
                          isSelected ? 'selected' : ''
                        } ${isToday ? 'today' : ''} ${dayEvents.length > 0 ? 'has-events' : ''}`}
                        onClick={() => handleSelectDate(day, true)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            handleSelectDate(day, true)
                          }
                        }}
                      >
                        <div className="calendar-day-number-row">
                          <span className="calendar-day-number">{day.getDate()}</span>
                          {day.getDate() === 1 && (
                            <span className="calendar-day-month-label">
                              {day.toLocaleDateString([], { month: 'short' })}
                            </span>
                          )}
                        </div>
                        <div className="calendar-day-events">
                          {isDense ? (
                            <button
                              type="button"
                              className="calendar-day-stack"
                              onClick={event => {
                                event.stopPropagation()
                                handleSelectDate(day, true)
                              }}
                            >
                              {dayTotals.modified > 0 && (
                                <span className="calendar-day-stack-chip modified">
                                  <PencilLine size={10} />
                                  {dayTotals.modified}
                                </span>
                              )}
                              {dayTotals.created > 0 && (
                                <span className="calendar-day-stack-chip created">
                                  <Plus size={10} />
                                  {dayTotals.created}
                                </span>
                              )}
                              {dayTotals.reminders + dayTotals.holidays > 0 && (
                                <span className="calendar-day-stack-chip reminder">
                                  {dayTotals.reminders + dayTotals.holidays} reminders
                                </span>
                              )}
                            </button>
                          ) : (
                            visibleEvents.map(event => renderEventPill(event))
                          )}
                          {hiddenCount > 0 && !isDense && (
                            <div className="calendar-day-more">+{hiddenCount} more</div>
                          )}
                          {isDense && <div className="calendar-day-more">Open timeline</div>}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
      </div>
    )
  }

  const renderWeekView = () => {
    const weekLabel = buildWeekLabel(weekDays[0], weekDays[6])
    return (
      <div className="calendar-week-board">
        <header className="calendar-time-header">
          <div className="calendar-time-header-copy">
            <h2>{visibleMonth.toLocaleDateString([], { month: 'long', year: 'numeric' })}</h2>
            <p>{weekLabel}</p>
          </div>
          <div className="calendar-nav">
            <button
              type="button"
              className="calendar-nav-btn"
              onClick={() => stepSelectedDate(-7)}
              aria-label="Previous week"
            >
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="calendar-today-btn" onClick={handleToday}>
              Today
            </button>
            <button
              type="button"
              className="calendar-nav-btn"
              onClick={() => stepSelectedDate(7)}
              aria-label="Next week"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </header>

        <div className="calendar-time-board">
          <div className="calendar-week-headings-row">
            <div className="calendar-time-gutter" />
            <div className="calendar-week-headings-grid">
              {weekDays.map(day => {
                const isTodayDay = sameDay(day, today)
                const isCurrentMonth = day.getMonth() === visibleMonth.getMonth()
                return (
                  <button
                    key={`week-heading-${toDateKey(day)}`}
                    type="button"
                    className={`calendar-week-heading ${isTodayDay ? 'today' : ''} ${
                      isCurrentMonth ? '' : 'muted'
                    }`}
                    onClick={() => handleSelectDate(day)}
                  >
                    <span>{day.toLocaleDateString([], { weekday: 'short' })}</span>
                    <strong>{day.getDate()}</strong>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="calendar-all-day-row">
            <div className="calendar-all-day-label">all-day</div>
            <div className="calendar-all-day-grid">
              {weekDays.map(day => {
                const dayEvents = getEventsForDate(day)
                const visible = dayEvents.slice(0, 2)
                const hiddenCount = Math.max(0, dayEvents.length - visible.length)
                const isTodayDay = sameDay(day, today)
                return (
                  <div
                    key={`all-day-${toDateKey(day)}`}
                    role="button"
                    tabIndex={0}
                    className={`calendar-all-day-cell ${isTodayDay ? 'today' : ''}`}
                    onClick={() => handleSelectDate(day)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        handleSelectDate(day)
                      }
                    }}
                  >
                    {visible.map(event => renderEventPill(event, true))}
                    {dayEvents.length === 0 && <div className="calendar-all-day-empty-slot" />}
                    {hiddenCount > 0 && <div className="calendar-all-day-more">+{hiddenCount} more</div>}
                  </div>
                )
              })}
            </div>
          </div>

          <div className="calendar-time-scroll week" ref={weekTimeScrollRef}>
            {HOUR_LABELS.map((label, hour) => (
              <div key={`week-hour-${hour}`} className="calendar-time-row week">
                <div className="calendar-time-label">{label}</div>
                <div className="calendar-week-hour-grid">
                  {weekDays.map(day => (
                    <div
                      key={`week-hour-cell-${hour}-${toDateKey(day)}`}
                      className={`calendar-week-hour-cell ${sameDay(day, today) ? 'today' : ''}`}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  const renderDayView = () => {
    const miniMonthDays = createMonthGrid(visibleMonth)
    const dayAllDayEvents = selectedDateEvents.slice(0, 4)
    const hiddenAllDayCount = Math.max(0, selectedDateEvents.length - dayAllDayEvents.length)

    return (
      <div className="calendar-day-board">
        <div className="calendar-day-shell">
          <div className="calendar-day-main">
            <header className="calendar-day-main-header">
              <h2>
                <strong>
                  {selectedDate.getDate()} {selectedDate.toLocaleDateString([], { month: 'long' })}
                </strong>{' '}
                {selectedDate.getFullYear()}
              </h2>
              <p>{selectedDate.toLocaleDateString([], { weekday: 'long' })}</p>
            </header>

            <div className="calendar-all-day-row single">
              <div className="calendar-all-day-label">all-day</div>
              <div className="calendar-all-day-single-cell">
                {dayAllDayEvents.map(event => renderEventPill(event, true))}
                {selectedDateEvents.length === 0 && <div className="calendar-all-day-empty-slot" />}
                {hiddenAllDayCount > 0 && (
                  <div className="calendar-all-day-more">+{hiddenAllDayCount} more</div>
                )}
              </div>
            </div>

            <div className="calendar-time-scroll day" ref={dayTimeScrollRef}>
              {HOUR_LABELS.map((label, hour) => (
                <div key={`day-hour-${hour}`} className="calendar-time-row day">
                  <div className="calendar-time-label">{label}</div>
                  <div className="calendar-day-hour-cell" />
                </div>
              ))}
            </div>
          </div>

          <aside className="calendar-day-side">
            <div className="calendar-day-side-nav">
              <button
                type="button"
                className="calendar-nav-btn"
                onClick={() => stepSelectedDate(-1)}
                aria-label="Previous day"
              >
                <ChevronLeft size={16} />
              </button>
              <button type="button" className="calendar-today-btn" onClick={handleToday}>
                Today
              </button>
              <button
                type="button"
                className="calendar-nav-btn"
                onClick={() => stepSelectedDate(1)}
                aria-label="Next day"
              >
                <ChevronRight size={16} />
              </button>
            </div>

            <div className="calendar-day-mini-month">
              <div className="calendar-day-mini-title">
                {visibleMonth.toLocaleDateString([], { month: 'long', year: 'numeric' })}
              </div>
              <div className="calendar-day-mini-weekdays">
                {WEEKDAY_LABELS.map((label, index) => (
                  <span key={`mini-${label}-${index}`}>{label[0]}</span>
                ))}
              </div>
              <div className="calendar-day-mini-grid">
                {miniMonthDays.map(day => {
                  const isCurrentMonth = day.getMonth() === visibleMonth.getMonth()
                  const isTodayDay = sameDay(day, today)
                  const isSelectedDay = sameDay(day, selectedDate)
                  return (
                    <button
                      key={`mini-day-${toDateKey(day)}`}
                      type="button"
                      className={`calendar-day-mini-cell ${isCurrentMonth ? '' : 'muted'} ${
                        isTodayDay ? 'today' : ''
                      } ${isSelectedDay ? 'selected' : ''}`}
                      onClick={() => handleSelectDate(day)}
                    >
                      {day.getDate()}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="calendar-day-side-empty">
              {selectedDateEvents.length > 0
                ? `${selectedDateEvents.length} event${selectedDateEvents.length > 1 ? 's' : ''} selected`
                : 'No Event Selected'}
            </div>
          </aside>
        </div>
      </div>
    )
  }

  const renderYearView = () => {
    return (
      <div className="calendar-year-board">
        <div className="calendar-year-scroll" onScroll={handleYearScroll} ref={yearScrollRef}>
          {yearPanels.map(year => (
            <section
              key={`year-panel-${year}`}
              className="calendar-year-panel"
              aria-label={`Year ${year}`}
            >
              <header className="calendar-year-panel-title">{year}</header>
              <div className="calendar-year-grid">
                {Array.from({ length: 12 }, (_, index) => {
                  const monthDate = new Date(year, index, 1)
                  const monthGrid = createMonthGrid(monthDate)
                  const isActiveMonth =
                    monthDate.getFullYear() === visibleMonth.getFullYear() &&
                    monthDate.getMonth() === visibleMonth.getMonth()
                  return (
                    <button
                      key={toMonthKey(monthDate)}
                      type="button"
                      className={`calendar-year-month-card ${isActiveMonth ? 'active' : ''}`}
                      onClick={() => {
                        setViewMode('month')
                        setVisibleMonth(new Date(monthDate.getFullYear(), monthDate.getMonth(), 1))
                        handleSelectDate(new Date(monthDate.getFullYear(), monthDate.getMonth(), 1))
                      }}
                    >
                      <div className="calendar-year-month-header">
                        <span className="calendar-year-month-title">
                          {monthDate.toLocaleDateString([], { month: 'long' })}
                        </span>
                      </div>
                      <div className="calendar-year-mini-weekdays">
                        {WEEKDAY_COMPACT_LABELS.map((label, weekdayIndex) => (
                          <span key={`${toMonthKey(monthDate)}-${label}-${weekdayIndex}`}>{label}</span>
                        ))}
                      </div>
                      <div className="calendar-year-mini-grid">
                        {monthGrid.map(day => {
                          const hasEvents = getEventsForDate(day).length > 0
                          const inCurrentMonth = day.getMonth() === monthDate.getMonth()
                          const isTodayDay = sameDay(day, today)
                          return (
                            <span
                              key={`${toMonthKey(monthDate)}-${toDateKey(day)}`}
                              className={`calendar-year-mini-day ${inCurrentMonth ? '' : 'muted'} ${
                                hasEvents ? 'has-events' : ''
                              } ${isTodayDay ? 'today' : ''}`}
                            >
                              {day.getDate()}
                            </span>
                          )
                        })}
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    )
  }

  const renderActiveView = () => {
    if (viewMode === 'day') return renderDayView()
    if (viewMode === 'week') return renderWeekView()
    if (viewMode === 'year') return renderYearView()
    return renderMonthView()
  }

  return (
    <section className="calendar-view">
      <header className="calendar-topbar">
        <div className="calendar-topbar-slot left">
          <button
            type="button"
            className={`calendar-circle-btn ${isComposerOpen ? 'active' : ''}`}
            aria-label="Add reminder"
            title="Add reminder to selected date"
            onClick={() => {
              setIsComposerOpen(prev => !prev)
              setIsSearchOpen(false)
            }}
          >
            <Plus size={18} />
          </button>
        </div>

        <div className="calendar-topbar-slot center">
          <div className="calendar-segmented">
            <button
              type="button"
              className={`calendar-segment-btn ${viewMode === 'day' ? 'active' : ''}`}
              onClick={() => setViewMode('day')}
            >
              Day
            </button>
            <button
              type="button"
              className={`calendar-segment-btn ${viewMode === 'week' ? 'active' : ''}`}
              onClick={() => setViewMode('week')}
            >
              Week
            </button>
            <button
              type="button"
              className={`calendar-segment-btn ${viewMode === 'month' ? 'active' : ''}`}
              onClick={() => setViewMode('month')}
            >
              Month
            </button>
            <button
              type="button"
              className={`calendar-segment-btn ${viewMode === 'year' ? 'active' : ''}`}
              onClick={() => setViewMode('year')}
            >
              Year
            </button>
          </div>
        </div>

        <div className="calendar-topbar-slot right">
          {isSearchOpen && (
            <input
              ref={searchInputRef}
              className="calendar-search-input"
              placeholder="Search events"
              value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
            />
          )}
          <button
            type="button"
            className={`calendar-circle-btn ${isSearchOpen ? 'active' : ''}`}
            aria-label="Search events"
            title="Search events"
            onClick={() => {
              handleToggleSearch()
              setIsComposerOpen(false)
            }}
          >
            <Search size={16} />
          </button>
        </div>
      </header>

      {isComposerOpen && (
        <div className="calendar-composer-popover">
          <div className="calendar-composer-title">Add reminder for {selectedDateLabel}</div>
          <div className="calendar-composer-row">
            <input
              ref={reminderInputRef}
              value={newReminder}
              onChange={event => setNewReminder(event.target.value)}
              placeholder="Reminder title"
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleAddReminder()
                }
              }}
            />
            <select
              value={newReminderCategory}
              onChange={event => setNewReminderCategory(event.target.value as ReminderCategory)}
            >
              <option value="event">Event</option>
              <option value="holiday">Holiday</option>
            </select>
            <button type="button" onClick={handleAddReminder}>
              Save
            </button>
          </div>
          {selectedReminders.length > 0 && (
            <div className="calendar-composer-list">
              {selectedReminders.map(reminder => (
                <div key={reminder.id} className="calendar-composer-item">
                  <span>{reminder.text}</span>
                  <button
                    type="button"
                    aria-label="Remove reminder"
                    onClick={() => handleRemoveReminder(selectedDateKey, reminder.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {showPeriodRow && (
        <div className={`calendar-period-row ${viewMode === 'year' ? 'year-mode' : ''}`}>
          <div className={`calendar-period-nav-group ${viewMode === 'year' ? 'year-mode' : ''}`}>
            {viewMode === 'year' ? (
              <>
                <h1 className="calendar-period-title year-mode">{periodTitle}</h1>
                <div className="calendar-nav year-mode">
                  <button
                    type="button"
                    className="calendar-nav-btn"
                    onClick={() => handleStepPeriod(-1)}
                    aria-label="Previous period"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button type="button" className="calendar-today-btn" onClick={handleToday}>
                    Today
                  </button>
                  <button
                    type="button"
                    className="calendar-nav-btn"
                    onClick={() => handleStepPeriod(1)}
                    aria-label="Next period"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="calendar-nav">
                  <button
                    type="button"
                    className="calendar-nav-btn"
                    onClick={() => handleStepPeriod(-1)}
                    aria-label="Previous period"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button type="button" className="calendar-today-btn" onClick={handleToday}>
                    Today
                  </button>
                  <button
                    type="button"
                    className="calendar-nav-btn"
                    onClick={() => handleStepPeriod(1)}
                    aria-label="Next period"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                <h1 className="calendar-period-title">{periodTitle}</h1>
              </>
            )}
          </div>
          {supportsDrawer && (
            <button
              type="button"
              className={`calendar-detail-toggle ${isDrawerOpen ? 'active' : ''}`}
              onClick={() => setIsDetailDrawerOpen(prev => !prev)}
            >
              Details
            </button>
          )}
        </div>
      )}

      <div className={`calendar-layout ${isDrawerOpen ? 'drawer-open' : ''} ${supportsDrawer ? '' : 'no-drawer'}`}>
        <div className="calendar-main-panel">{renderActiveView()}</div>
        {supportsDrawer && (
          <aside className="calendar-detail-drawer">
            <header className="calendar-detail-header">
              <div>
                <h2>{selectedDate.toLocaleDateString([], { month: 'short', day: 'numeric' })}</h2>
                <p>{selectedDate.toLocaleDateString([], { weekday: 'long', year: 'numeric' })}</p>
              </div>
              <button
                type="button"
                className="calendar-detail-close"
                onClick={() => setIsDetailDrawerOpen(false)}
                aria-label="Close details panel"
              >
                <X size={14} />
              </button>
            </header>
            <div className="calendar-detail-counts">
              <span className="calendar-detail-count created">
                <Plus size={10} />
                {selectedDateTotals.created}
              </span>
              <span className="calendar-detail-count modified">
                <PencilLine size={10} />
                {selectedDateTotals.modified}
              </span>
              <span className="calendar-detail-count neutral">{selectedDateTotals.total} total</span>
            </div>
            <div className="calendar-detail-timeline">
              {selectedDateEvents.length === 0 && (
                <div className="calendar-detail-empty">No activity for this day.</div>
              )}
              {selectedDateEvents.map((event, index) => (
                <div key={`${event.id}-detail`} className="calendar-detail-item">
                  <span className="calendar-detail-item-index">{index + 1}</span>
                  <div className="calendar-detail-item-main">
                    <div className={`calendar-detail-item-type ${event.type}`}>
                      <span className={`calendar-event-icon ${event.type}`}>{renderEventIcon(event.type)}</span>
                      <span>{eventTypeLabel(event.type)}</span>
                    </div>
                    {event.filePath ? (
                      <button
                        type="button"
                        className="calendar-detail-item-link"
                        onClick={() => openCalendarEvent(event)}
                      >
                        {event.text}
                      </button>
                    ) : (
                      <div className="calendar-detail-item-text">{event.text}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="calendar-detail-footer">
              <div>
                Month totals: {visibleMonthSummary.total} items across {visibleMonthSummary.activeDays} active days.
              </div>
            </div>
          </aside>
        )}
      </div>
    </section>
  )
}
