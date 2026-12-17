import React, { Suspense } from 'react'
import { Spinner } from '@heroui/react'
import type { BaseEditorProps } from './monaco-editor-impl'

const LazyBaseEditor = React.lazy(() => import('./monaco-editor-impl'))

export const BaseEditor: React.FC<BaseEditorProps> = (props) => {
  return (
    <Suspense
      fallback={
        <div className="flex h-full w-full items-center justify-center">
          <Spinner />
        </div>
      }
    >
      <LazyBaseEditor {...props} />
    </Suspense>
  )
}
