import { useCallback, useEffect, useRef, useState } from 'react'
import type { PdfComment } from '@/types'

type CommentMap = Map<number, PdfComment[]>

const mapFromComments = (comments: PdfComment[]): CommentMap => {
  const map = new Map<number, PdfComment[]>()
  for (const comment of comments) {
    const pageComments = map.get(comment.pageNumber) || []
    map.set(comment.pageNumber, [...pageComments, comment])
  }
  return map
}

const flattenComments = (map: CommentMap): PdfComment[] => {
  const all: PdfComment[] = []
  for (const pageComments of map.values()) {
    all.push(...pageComments)
  }
  return all
}

interface UsePdfCommentsReturn {
  comments: CommentMap
  addComment: (comment: PdfComment) => void
  updateComment: (commentId: string, update: Partial<PdfComment>) => void
  deleteComment: (commentId: string) => void
  clearAll: () => void
  getPageComments: (pageNumber: number) => PdfComment[]
}

export function usePdfComments(filePath: string | null): UsePdfCommentsReturn {
  const [comments, setComments] = useState<CommentMap>(new Map())
  const saveTimeoutRef = useRef<number | null>(null)
  const isHydratingRef = useRef(false)

  useEffect(() => {
    let active = true
    if (!filePath) {
      setComments(new Map())
      isHydratingRef.current = false
      return () => {
        active = false
      }
    }

    isHydratingRef.current = true
    if (!window.api?.pdfCommentsRead) {
      console.warn('PDF comments API not available; skipping load.')
      isHydratingRef.current = false
      return () => {
        active = false
      }
    }
    window.api.pdfCommentsRead(filePath)
      .then((loaded) => {
        if (!active) return
        setComments(mapFromComments(Array.isArray(loaded) ? loaded : []))
      })
      .catch((error) => {
        console.error('Failed to load PDF comments:', error)
      })
      .finally(() => {
        if (active) isHydratingRef.current = false
      })

    return () => {
      active = false
    }
  }, [filePath])

  useEffect(() => {
    if (saveTimeoutRef.current) {
      window.clearTimeout(saveTimeoutRef.current)
      saveTimeoutRef.current = null
    }
    if (!filePath || isHydratingRef.current) return
    saveTimeoutRef.current = window.setTimeout(() => {
      if (!window.api?.pdfCommentsWrite) {
        console.warn('PDF comments API not available; skipping save.')
        return
      }
      const payload = { filePath, comments: flattenComments(comments) }
      window.api.pdfCommentsWrite(payload).catch((error) => {
        console.error('Failed to save PDF comments:', error)
      })
    }, 400)
    return () => {
      if (saveTimeoutRef.current) {
        window.clearTimeout(saveTimeoutRef.current)
        saveTimeoutRef.current = null
      }
    }
  }, [comments, filePath])

  const addComment = useCallback((comment: PdfComment) => {
    setComments((current) => {
      const next = new Map(current)
      const pageComments = next.get(comment.pageNumber) || []
      next.set(comment.pageNumber, [...pageComments, comment])
      return next
    })
  }, [])

  const updateComment = useCallback((commentId: string, update: Partial<PdfComment>) => {
    setComments((current) => {
      const next = new Map(current)
      for (const [page, pageComments] of next.entries()) {
        const idx = pageComments.findIndex((item) => item.id === commentId)
        if (idx === -1) continue
        const updated = { ...pageComments[idx], ...update, updatedAt: Date.now() }
        const newPageComments = [...pageComments]
        newPageComments[idx] = updated
        next.set(page, newPageComments)
        return next
      }
      return current
    })
  }, [])

  const deleteComment = useCallback((commentId: string) => {
    setComments((current) => {
      const next = new Map(current)
      for (const [page, pageComments] of next.entries()) {
        const filtered = pageComments.filter((item) => item.id !== commentId)
        if (filtered.length === pageComments.length) continue
        if (filtered.length === 0) {
          next.delete(page)
        } else {
          next.set(page, filtered)
        }
        return next
      }
      return current
    })
  }, [])

  const clearAll = useCallback(() => {
    setComments(new Map())
  }, [])

  const getPageComments = useCallback(
    (pageNumber: number) => comments.get(pageNumber) || [],
    [comments]
  )

  return {
    comments,
    addComment,
    updateComment,
    deleteComment,
    clearAll,
    getPageComments
  }
}
