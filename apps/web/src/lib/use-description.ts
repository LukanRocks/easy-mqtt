import { useState } from 'react'

// Preserve both the draft and the version it was based on during refetches.
export function useDescription(saved = '') {
  const [draft, setDraft] = useState<{ original: string; value: string }>()
  return {
    textdescription: draft?.value ?? saved,
    originalDescription: draft?.original ?? saved,
    setTextdescription: (value: string) => setDraft((prev) => ({ original: prev?.original ?? saved, value })),
    resetDescription: () => setDraft(undefined),
  }
}
