"use client";

import { CalendarDays, ClipboardList, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { TagPill } from "@/components/app/ui/tag-pill";
import { AnimatedSlotList } from "@/components/app/v3/AnimatedSlotList";
import { AnimatedSlotListItemContent } from "@/components/app/v3/AnimatedSlotListItemContent";
import { DetailPanel, DetailPanelFooterActions } from "@/components/app/v3/DetailPanel";
import { FormCard } from "@/components/app/v3/FormCard";
import { InfoCard } from "@/components/app/v3/InfoCard";
import { InfoRow } from "@/components/app/v3/InfoRow";
import { ListPanel } from "@/components/app/v3/ListPanel";
import { QuickActionButton } from "@/components/app/v3/QuickActionButton";
import { StatMini } from "@/components/app/v3/StatMini";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  APP_CONTENT_BODY_CARD_CLASS_NAME,
  APP_CONTENT_BODY_CARD_OUTLINED_CLASS_NAME,
  AppContentCard,
} from "@/components/ui/app-surface";
import { Button } from "@/components/ui/button";
import { CardShell } from "@/components/ui/card-shell";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "desktop_catalog_demo_detail";
const list = `${component}_columns_list`;
const panel = `${component}_columns_panel`;
const body = `${panel}_main_scroll-content_body`;
const copy = demoContent.detail;
const clients = demoContent.clients.slice(0, 4);

export function DemoDetailScreen() {
  const [client, setClient] = useState<(typeof clients)[number]>(clients[0]);

  return (
    <section
      data-component={component}
      data-source-component="DemoDetailScreen"
      className={styles.screen}
      data-slot="screen"
      aria-label={demoContent.navigation.detail}
    >
      <div data-component={`${component}_columns`} className={styles["detail-columns"]} data-slot="detail-columns">
        <ListPanel data-component={list} title={copy.title} subtitle={copy.subtitle}>
          <AnimatedSlotList
            data-component={`${list}_clients`}
            items={clients}
            isLoading={false}
            getItemKey={(item) => item.id}
            getSlotState={({ item }) => ({ isActive: client.id === item?.id, isInteractive: true })}
            getSlotProps={({ item }) => ({ "data-component": `${list}_clients_${item?.id ?? "pending"}` })}
            onSlotClick={setClient}
            render={({ item }) => item && (
              <AnimatedSlotListItemContent
                data-component={`${list}_clients_${item.id}_content`}
                icon={Users}
                title={item.name}
                subtitle={item.area}
                status={(
                  <DemoMark kind="status-badge">
                    <StatusBadge data-component={`${list}_clients_${item.id}_content_status_badge`} variant={item.status} size="sm">
                      {demoContent.status[item.status]}
                    </StatusBadge>
                  </DemoMark>
                )}
              />
            )}
          />
        </ListPanel>
        <DetailPanel
          data-component={panel}
          title={client.name}
          subtitle={copy.panelSubtitle}
          badges={(
            <DemoMark kind="status-badge">
              <StatusBadge data-component={`${panel}_header_title-group_title-row_status`} variant={client.status} size="sm">
                {demoContent.status[client.status]}
              </StatusBadge>
            </DemoMark>
          )}
          badgesRight={(
            <DemoMark kind="tag-pill">
              <TagPill data-component={`${panel}_header_title-group_title-row_service`} variant={client.tag}>
                {client.service}
              </TagPill>
            </DemoMark>
          )}
          footer={(
            <DetailPanelFooterActions data-component={`${panel}_footer_actions`}>
              <Button asChild variant="outline" data-component={`${panel}_footer_actions_back`}>
                <Link href="/catalog/demo/list" prefetch={false}>{demoContent.navigation.list}</Link>
              </Button>
              <Button asChild variant="positive" data-component={`${panel}_footer_actions_edit`}>
                <Link href="/catalog/demo/form" prefetch={false}>{demoContent.actions.edit}</Link>
              </Button>
            </DetailPanelFooterActions>
          )}
        >
          <div data-component={body} className={styles["detail-content"]} data-slot="detail-content">
            <DemoMark kind="content-card">
              <InfoCard data-component={`${body}_client`} title={copy.clientTitle}>
                <InfoRow data-component={`${body}_client_body_contact`} label={copy.contact} value={demoContent.phone} />
                <InfoRow data-component={`${body}_client_body_area`} label={copy.area} value={client.area} />
              </InfoCard>
            </DemoMark>
            <DemoMark kind="content-card">
              <AppContentCard data-component={`${body}_service`} title={copy.serviceTitle} description={copy.serviceDescription}>
                <InfoRow data-component={`${body}_service_body_reference`} label={copy.referenceLabel}
                  value={<span className="font-mono">{copy.reference}</span>} />
                <InfoRow data-component={`${body}_service_body_visit`} label={copy.nextVisit} value={copy.date} />
              </AppContentCard>
            </DemoMark>
            <AppContentCard data-component={`${body}_requests`} title={copy.requests} variant="muted">
              <p data-component={`${body}_requests_body_note`} className={APP_CONTENT_BODY_CARD_CLASS_NAME}>{copy.requestNote}</p>
            </AppContentCard>
            <AppContentCard data-component={`${body}_provider`} title={copy.providerTitle} variant="outlined">
              <p data-component={`${body}_provider_body_name`} className={APP_CONTENT_BODY_CARD_OUTLINED_CLASS_NAME}>{copy.provider}</p>
            </AppContentCard>
            <FormCard data-component={`${body}_preparation`} title={copy.visitTitle}>
              <p>{copy.visitNote}</p>
            </FormCard>
            <DemoMark kind="content-card">
              <CardShell data-component={`${body}_visit`} animated={false}>
                <div data-slot="detail-content" className={styles["detail-content"]}>
                  <StatMini data-component={`${body}_visit_stat`} icon={CalendarDays} value={copy.statValue} label={copy.statLabel} />
                  <div data-slot="action-row" className={styles["action-row"]}>
                    <QuickActionButton href="/catalog/demo/form" label={copy.schedule} icon={CalendarDays} className="flex-1 min-w-0" />
                    <QuickActionButton href="/catalog/demo/feedback" label={copy.record} icon={ClipboardList} className="flex-1 min-w-0" />
                  </div>
                </div>
              </CardShell>
            </DemoMark>
            <Alert data-component={`${body}_warning`} variant="warning">
              <AlertTitle>{copy.warningTitle}</AlertTitle>
              <AlertDescription>{copy.warningDescription}</AlertDescription>
            </Alert>
          </div>
        </DetailPanel>
      </div>
    </section>
  );
}
