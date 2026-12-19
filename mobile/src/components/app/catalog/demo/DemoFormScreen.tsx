"use client";

import Link from "next/link";
import { useState } from "react";
import { FormNativeSelect, FormSection } from "@/components/app/ui/form-section";
import { InputField } from "@/components/app/v3/InputField";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "mobile_catalog_demo_form";
const card = `${component}_card`;
const content = `${card}_content`;
const form = `${content}_form`;
const profile = `${form}_profile`;
const visit = `${form}_visit`;
const copy = demoContent.form;

function VisitSelect({ base, label, options, size = "default", invalid = false }: {
  base: string;
  label: string;
  options: readonly { value: string; label: string }[];
  size?: "default" | "sm";
  invalid?: boolean;
}) {
  return (
    <Select defaultValue={invalid ? undefined : options[0].value}>
      <SelectTrigger data-component={`${base}_trigger`} aria-label={label}
        aria-invalid={invalid || undefined} size={size}>
        <SelectValue placeholder={copy.placeholder} />
      </SelectTrigger>
      <SelectContent data-component={`${base}_options`}>
        {options.map(({ value, label }) => (
          <SelectItem key={value} value={value} data-component={`${base}_options_${value}`}>{label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function DemoFormScreen() {
  const [submitted, setSubmitted] = useState(false);

  return (
    <section aria-labelledby={`${component}_heading`} data-component={component} data-slot="screen"
      className={styles.screen}>
      <DemoMark kind="content-card">
        <Card data-component={card}>
          <CardHeader data-component={`${card}_header`}>
            <CardTitle id={`${component}_heading`} data-component={`${card}_header_title`}>
              {copy.title}
            </CardTitle>
          </CardHeader>
          <CardContent data-component={content}>
            <form data-component={form} className={styles.fields} data-slot="fields"
              onSubmit={(event) => { event.preventDefault(); setSubmitted(true); }}>
              <FormSection title={copy.profile} data-component={profile}>
                <InputField data-component={`${profile}_name`} title={copy.name} inputProps={{
                  id: `${profile}_name_control`,
                  "data-component": `${profile}_name_control`,
                  defaultValue: demoContent.list.rows[0].name,
                }} />
                <DemoMark kind="error-field">
                  <InputField data-component={`${profile}_phone`} title={copy.phone}
                    message={copy.missingPhone} messageTone="error" messageId={`${profile}_phone_message`}
                    inputProps={{
                      id: `${profile}_phone_control`,
                      "data-component": `${profile}_phone_control`,
                      "aria-invalid": true,
                      "aria-describedby": `${profile}_phone_message`,
                      placeholder: copy.phoneValue,
                      type: "tel",
                    }} />
                </DemoMark>
                <InputField data-component={`${profile}_assigned`} title={copy.assigned} inputProps={{
                  id: `${profile}_assigned_control`,
                  "data-component": `${profile}_assigned_control`,
                  defaultValue: copy.assignedValue,
                  disabled: true,
                }} />
                <Input data-component={`${profile}_reference`} variant="default" aria-label={copy.reference}
                  defaultValue={copy.referenceValue} disabled />
                <DemoMark kind="error-field">
                  <Input data-component={`${profile}_address`} variant="default" aria-label={copy.address}
                    placeholder={copy.missingAddress} error aria-invalid />
                </DemoMark>
                <Input data-component={`${profile}_alias`} variant="v3" aria-label={copy.alias}
                  placeholder={copy.alias} />
                <Input data-component={`${profile}_status`} variant="v3-pill" aria-label={copy.status}
                  defaultValue={demoContent.list.pending} />
              </FormSection>
              <FormSection title={copy.service} data-component={visit}>
                <DemoMark kind="error-field">
                  <VisitSelect base={`${visit}_district`} label={copy.district} options={copy.districtOptions} invalid />
                </DemoMark>
                <VisitSelect base={`${visit}_service`} label={copy.service} options={copy.serviceOptions} />
                <VisitSelect base={`${visit}_schedule`} label={copy.schedule} options={copy.scheduleOptions} size="sm" />
                <FormNativeSelect data-component={`${visit}_native-schedule`} options={copy.scheduleOptions}
                  aria-label={copy.schedule} defaultValue={copy.scheduleOptions[0].value} />
                <Textarea data-component={`${visit}_notes`} aria-label={copy.notes} defaultValue={copy.notesValue} />
                <label data-slot="action-row" className={styles["action-row"]}>
                  <Checkbox data-component={`${visit}_consent`} defaultChecked />
                  {copy.consent}
                </label>
                <label data-slot="action-row" className={styles["action-row"]}>
                  <Switch data-component={`${visit}_reminder`} defaultChecked />
                  {copy.remind}
                </label>
                <label data-slot="action-row" className={styles["action-row"]}>
                  <Switch data-component={`${visit}_locked`} defaultChecked disabled />
                  {copy.locked}
                </label>
              </FormSection>
              <div data-component={`${form}_actions`} data-slot="action-row" className={styles["action-row"]}>
                <Button asChild variant="neutral">
                  <Link href="/catalog/demo/list" prefetch={false} data-component={`${form}_actions_cancel`}>
                    {demoContent.actions.cancel}
                  </Link>
                </Button>
                <Button data-component={`${form}_actions_save`} type="submit">{demoContent.actions.save}</Button>
              </div>
              {submitted && <p role="status">{copy.submitted}</p>}
            </form>
          </CardContent>
        </Card>
      </DemoMark>
    </section>
  );
}
