"use client";

import { CalendarDays, ChevronRight, Plus, Search, Users } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { TagPill } from "@/components/app/ui/tag-pill";
import { PageHeader } from "@/components/app/v3/PageHeader";
import { PanelTitleGroup } from "@/components/app/v3/PanelTitleGroup";
import { StatMini } from "@/components/app/v3/StatMini";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "desktop_catalog_demo_list";
const copy = demoContent.list;
const statusOptions = Object.entries(demoContent.status);
const statIcons = [Users, CalendarDays, CalendarDays] as const;

export function DemoListScreen() {
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [area, setArea] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("recent");
  const clients = demoContent.clients.filter((client) =>
    client.name.includes(search.trim()) && client.area.includes(area.trim()) &&
    (status === "all" || status === client.status));
  if (sort === "name") clients.sort((a, b) => a.name.localeCompare(b.name, "ko"));

  return (
    <section data-component={component} data-source-component="DemoListScreen" className={styles.screen} data-slot="screen">
      <PageHeader
        title={copy.title}
        icon={Users}
        actions={(
          <div data-component={`${component}_actions`} className={styles["action-row"]} data-slot="action-row">
            <Button asChild variant="secondary" data-component={`${component}_actions_feedback`}>
              <Link href="/catalog/demo/feedback" prefetch={false}>{copy.preview}</Link>
            </Button>
            <Button asChild variant="outline" data-component={`${component}_actions_detail`}>
              <Link href="/catalog/demo/detail" prefetch={false}>{demoContent.actions.view}</Link>
            </Button>
            <Button asChild variant="destructive" data-component={`${component}_actions_removal`}>
              <Link href="/catalog/demo/feedback" prefetch={false}>{copy.removal}</Link>
            </Button>
            <Button asChild variant="positive" data-component={`${component}_actions_register`}>
              <Link href="/catalog/demo/form" prefetch={false}><Plus aria-hidden="true" />{copy.add}</Link>
            </Button>
            <Button type="button" size="icon" variant="ghost" aria-label={copy.search}
              data-component={`${component}_actions_search`} onClick={() => searchInput.current?.focus()}>
              <Search aria-hidden="true" />
            </Button>
          </div>
        )}
      />
      <div data-component={`${component}_stats`} className={styles.stats} data-slot="stats">
        {copy.stats.map(({ label, value }, index) => (
          <StatMini key={label} data-component={`${component}_stats_stat-${index}`} icon={statIcons[index]}
            value={value} label={label} colorIndex={index} />
        ))}
      </div>
      <div data-component={`${component}_toolbar`} className={styles.toolbar} data-slot="toolbar">
        <Input
          ref={searchInput}
          data-component={`${component}_toolbar_name`}
          type="search"
          aria-label={copy.search}
          placeholder={copy.search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Input
          data-component={`${component}_toolbar_area`}
          variant="v3-pill"
          type="search"
          aria-label={copy.searchByArea}
          placeholder={copy.searchByArea}
          value={area}
          onChange={(event) => setArea(event.target.value)}
        />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger data-component={`${component}_toolbar_status`} aria-label={copy.filter}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent data-component={`${component}_toolbar_status_options`}>
            <SelectItem value="all">{copy.allStatuses}</SelectItem>
            {statusOptions.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger data-component={`${component}_toolbar_sort`} size="sm" aria-label={copy.sort}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent data-component={`${component}_toolbar_sort_options`}>
            {copy.sortOptions.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div data-component={`${component}_clients`} className={styles["client-rows"]} data-slot="client-rows">
        {clients.length === 0 && <p role="status">{copy.noResults}</p>}
        {clients.map((client, index) => {
          const base = `${component}_clients_${client.id}`;
          const badgeSize = index % 2 === 0 ? "sm" : "default";
          return (
            <DemoMark kind="content-card" key={client.id}>
              <Card variant="v3" data-component={base} className={styles["client-row"]} data-slot="client-row">
                <Checkbox data-component={`${base}_check`} aria-label={`${client.name} ${copy.selectRow}`}
                  defaultChecked={client.id === "b01"} disabled={client.status === "terminated"} />
                <div className={styles["client-summary"]} data-slot="client-summary">
                  <PanelTitleGroup data-component={`${base}_client`} title={client.name}
                    subtitle={`${demoContent.phone} · ${client.area}`} />
                </div>
                <div data-component={`${base}_badges`} className={styles["badge-row"]} data-slot="badge-row">
                  <DemoMark kind="status-badge">
                    <StatusBadge data-component={`${base}_badges_status`} variant={client.status} size={badgeSize}>
                      {demoContent.status[client.status]}
                    </StatusBadge>
                  </DemoMark>
                  <DemoMark kind="tag-pill">
                    <TagPill data-component={`${base}_badges_service`} variant={client.tag} size={badgeSize}>
                      {client.service}
                    </TagPill>
                  </DemoMark>
                  {client.labels.map(([variant, label]) => (
                    <Badge key={variant} data-component={`${base}_badges_${variant}`} variant={variant}>{label}</Badge>
                  ))}
                </div>
                <Button asChild size="icon" variant="ghost" data-component={`${base}_open`}>
                  <Link href="/catalog/demo/detail" prefetch={false} aria-label={`${client.name} ${demoContent.actions.view}`}>
                    <ChevronRight aria-hidden="true" />
                  </Link>
                </Button>
              </Card>
            </DemoMark>
          );
        })}
      </div>
      <nav data-component={`${component}_pagination`} aria-label={copy.pagination} className={styles.pagination} data-slot="pagination">
        <Button type="button" size="sm" variant="outline" data-component={`${component}_pagination_previous`} disabled>{copy.previous}</Button>
        <span>{copy.pageCount}</span>
        <Button type="button" size="sm" variant="outline" data-component={`${component}_pagination_next`} disabled>{copy.next}</Button>
      </nav>
    </section>
  );
}
