import type { ReactNode } from "react";

export function Panel({ id, title, detail, children }: { id: string; title: string; detail?: string; children: ReactNode }) {
  return <section aria-labelledby={id}>
    <header><h1 id={id}>{title}</h1>{detail && <span className="label">{detail}</span>}</header>
    {children}
  </section>;
}

export function Metrics({ items }: { items: { label: string; value: string }[] }) {
  return <dl className="metrics">{items.map(item => <div key={item.label}>
    <dt>{item.label}</dt><dd>{item.value}</dd>
  </div>)}</dl>;
}
