"use client";

import { useRef, useState } from "react";
import { FormField } from "@/components/app/ui/form-section";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { APP_DIALOG_SURFACE_CLASS_NAME, AppContentCard } from "@/components/ui/app-surface";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "desktop_catalog_demo_feedback";
const dialog = `${component}_dialogs_body_schedule`;
const copy = demoContent.feedback;

export function DemoFeedbackScreen() {
  const [modalOpen, setModalOpen] = useState(false);
  const modalOpener = useRef<HTMLButtonElement>(null);

  return (
    <section data-component={component} data-source-component="DemoFeedbackScreen" className={styles.screen} data-slot="screen"
      aria-label={copy.title}>
      <DemoMark kind="content-card">
        <AppContentCard data-component={`${component}_dialogs`} title={copy.dialogs}>
          <div data-slot="action-row" className={styles["action-row"]}>
            <Dialog>
              <DialogTrigger asChild>
                <Button type="button" variant="positive" data-component={`${component}_dialogs_body_open-schedule`}>
                  {copy.openDialog}
                </Button>
              </DialogTrigger>
              <DialogContent data-component={dialog} className={APP_DIALOG_SURFACE_CLASS_NAME}>
                <DialogHeader data-component={`${dialog}_header`}>
                  <DialogTitle data-component={`${dialog}_header_title`}>{copy.dialogTitle}</DialogTitle>
                  <DialogDescription data-component={`${dialog}_header_description`}>{copy.dialogDescription}</DialogDescription>
                </DialogHeader>
                <div data-component={`${dialog}_fields`} data-slot="dialog-fields" className={styles["dialog-fields"]}>
                  <FormField data-component={`${dialog}_fields_date`} htmlFor="demo-dialog-date" label={copy.dialogField}>
                    <Input data-component={`${dialog}_fields_date_input`} id="demo-dialog-date" type="date" defaultValue={copy.date} />
                  </FormField>
                  <FormField data-component={`${dialog}_fields_provider`} htmlFor="demo-dialog-provider" label={demoContent.form.provider}>
                    <Select defaultValue={demoContent.form.providerOptions[0].value}>
                      <SelectTrigger id="demo-dialog-provider" data-component={`${dialog}_fields_provider_trigger`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent data-component={`${dialog}_fields_provider_options`}>
                        {demoContent.form.providerOptions.map(({ value, label }) =>
                          <SelectItem key={value} value={value}>{label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </FormField>
                </div>
                <DialogFooter data-component={`${dialog}_footer`}>
                  <DialogClose asChild>
                    <Button type="button" variant="neutral" data-component={`${dialog}_footer_cancel`}>
                      {demoContent.actions.cancel}
                    </Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button type="button" variant="positive" data-component={`${dialog}_footer_save`}>
                      {demoContent.actions.save}
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <Button type="button" variant="destructive" ref={modalOpener}
              data-component={`${component}_dialogs_body_open-removal`} onClick={() => setModalOpen(true)}>
              {copy.openModal}
            </Button>
            <TwoButtonModal
              data-component={`${component}_dialogs_body_removal`}
              open={modalOpen}
              onOpenChange={setModalOpen}
              title={copy.modalTitle}
              description={copy.modalDescription}
              cancelLabel={demoContent.actions.cancel}
              approvalLabel={copy.modalConfirm}
              approvalVariant="destructive"
              onApprove={() => setModalOpen(false)}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                modalOpener.current?.focus();
              }}
              size="review"
              isDescriptionVisuallyHidden={false}
            />
          </div>
        </AppContentCard>
      </DemoMark>
      <DemoMark kind="content-card">
        <AppContentCard data-component={`${component}_toasts`} title={copy.toastHeading}>
          <div data-slot="action-row" className={styles["action-row"]}>
            {copy.toasts.map(({ variant, label, shortLabel, title, description }) => (
              <div key={variant} data-slot="action-row" className={styles["action-row"]}>
                <Button type="button" variant="outline" size="sm"
                  data-component={`${component}_toasts_body_${variant}-with-title`}
                  onClick={() => toast({ variant, title, description })}>
                  {label}
                </Button>
                <Button type="button" variant="outline" size="sm"
                  data-component={`${component}_toasts_body_${variant}-without-title`}
                  onClick={() => toast({ variant, description })}>
                  {shortLabel}
                </Button>
              </div>
            ))}
          </div>
        </AppContentCard>
      </DemoMark>
      <div data-component={`${component}_alerts`} className={styles.alerts} data-slot="alerts">
        {copy.alerts.map(({ variant, title, description }) => (
          <Alert variant={variant} key={variant} data-component={`${component}_alerts_${variant}`}>
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>{description}</AlertDescription>
          </Alert>
        ))}
      </div>
    </section>
  );
}
