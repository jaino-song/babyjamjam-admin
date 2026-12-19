"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarDays, Users } from "lucide-react";
import { ClientLikeRow, ListCard } from "@/components/app/mobile-redesign/primitives";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { TagPill } from "@/components/app/ui/tag-pill";
import { InputField } from "@/components/app/v3/InputField";
import { StatMini } from "@/components/app/v3/StatMini";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "mobile_catalog_demo_list";
const copy = demoContent.list;
const card = `${component}_customers`;
const badges = `${card}_badges`;

export function DemoListScreen() {
  const [query, setQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<string>(copy.all);
  const filters = [
    { label: copy.all, count: copy.rows.length },
    { label: copy.active, count: copy.rows.filter(({ badge }) => badge === copy.active).length },
    { label: copy.pending, count: copy.rows.filter(({ badge }) => badge === copy.pending).length },
  ];
  const rows = copy.rows.filter(({ name, badge }) =>
    name.includes(query.trim()) && (activeFilter === copy.all || badge === activeFilter));

  return (
    <section aria-labelledby={`${component}_heading`} data-component={component} data-slot="screen"
      className={styles.screen}>
      <div data-component={`${component}_header`} data-slot="action-row" className={styles["action-row"]}>
        <h1 id={`${component}_heading`}>{copy.title}</h1>
        <Button asChild variant="default">
          <Link href="/catalog/demo/form" prefetch={false} data-component={`${component}_header_add`}>{copy.add}</Link>
        </Button>
        <Button asChild variant="secondary">
          <Link href="/catalog/demo/detail" prefetch={false} data-component={`${component}_header_view`}>{copy.view}</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/catalog/demo/feedback" prefetch={false} data-component={`${component}_header_feedback`}>{copy.feedback}</Link>
        </Button>
        <Button type="button" variant="destructive" data-component={`${component}_header_clear`}
          onClick={() => setQuery("")}>{copy.clear}</Button>
        <Button type="button" variant="neutral" data-component={`${component}_header_all`}
          onClick={() => setActiveFilter(copy.all)}>{copy.all}</Button>
      </div>
      <InputField data-component={`${component}_search`} title={copy.search} inputProps={{
        id: `${component}_search_control`,
        "data-component": `${component}_search_control`,
        type: "search",
        placeholder: copy.placeholder,
        value: query,
        onChange: (event) => setQuery(event.target.value),
      }} />
      <div data-component={`${component}_stats`} data-slot="stat-row" className={styles["stat-row"]}>
        <StatMini variant="compact" tone="green" icon={Users} value={filters[1].count}
          label={copy.active} data-component={`${component}_stats_active`} />
        <StatMini variant="compact" icon={CalendarDays} value={filters[2].count}
          label={copy.pending} data-component={`${component}_stats_pending`} />
      </div>
      <div className="shell-content">
        <ListCard data-component={card} title={copy.title} count={`${rows.length}${copy.countSuffix}`}
          filters={filters} activeFilter={activeFilter} onFilterChange={setActiveFilter} loadMore={false}
          beforeScroll={
            <div data-component={badges} data-slot="fields" className={styles.fields}>
              <div data-slot="badge-row" className={styles["badge-row"]}>
                <DemoMark kind="status-badge">
                  <StatusBadge data-component={`${badges}_active`} size="sm" variant="in_progress">{copy.active}</StatusBadge>
                </DemoMark>
                <DemoMark kind="status-badge">
                  <StatusBadge data-component={`${badges}_pending`} size="default" variant="waiting">{copy.pending}</StatusBadge>
                </DemoMark>
                <DemoMark kind="tag-pill">
                  <TagPill data-component={`${badges}_visit`} size="sm" variant="emerald">{copy.tags[0]}</TagPill>
                </DemoMark>
                <DemoMark kind="tag-pill">
                  <TagPill data-component={`${badges}_consultation`} size="default" variant="sky">{copy.tags[1]}</TagPill>
                </DemoMark>
                {copy.badges.map(({ variant, label }) => (
                  <Badge key={variant} variant={variant} data-component={`${badges}_${variant}`}>{label}</Badge>
                ))}
              </div>
              <p>{copy.badgeNote}</p>
            </div>
          }>
          {rows.length === 0 && <p>{copy.empty}</p>}
          {rows.map((row) => (
            <ClientLikeRow key={row.name} data-component={`${card}_body_row-${copy.rows.indexOf(row) + 1}`} row={row} />
          ))}
        </ListCard>
      </div>
    </section>
  );
}
