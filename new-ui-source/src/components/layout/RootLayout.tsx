import { Suspense, useEffect, useRef } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { PageTransitionBoundary, usePageTransition } from '@/context/PageTransitionContext'

export default function RootLayout() {
  const location = useLocation()
  const { beginTransition } = usePageTransition()
  const isInitialRenderRef = useRef(true)

  useEffect(() => {
    if (isInitialRenderRef.current) {
      isInitialRenderRef.current = false
      return
    }
    beginTransition()
  }, [beginTransition, location.key])

  return (
    <PageTransitionBoundary key={location.key}>
      {/* Pages are lazy chunks (routes.tsx); the fallback matches the auth gate's blank screen. */}
      <Suspense fallback={<div className="h-screen w-full bg-[var(--life-neutral-020)]" />}>
        <Outlet />
      </Suspense>
    </PageTransitionBoundary>
  )
}
