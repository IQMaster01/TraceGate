import { createRoot } from 'react-dom/client'
import './style.css'

const root = document.getElementById('root')
if (root === null) throw new Error('Missing TraceGate root element')

createRoot(root).render(
  <main className="mx-auto max-w-3xl p-8">
    <h1 className="text-3xl font-semibold">TraceGate</h1>
  </main>,
)
