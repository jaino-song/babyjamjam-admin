"use client";

import { useState } from "react";
import {
  FormChip,
  FormField,
  FormGrid,
  FormHelperText,
  FormNativeSelect,
  FormSection,
  FormTextInput,
} from "@/components/app/ui/form-section";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SurfaceCard } from "@/components/ui/surface-card";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "desktop_catalog_demo_form";
const profile = `${component}_form_columns_profile_content_basic`;
const visit = `${component}_form_columns_visit_content_schedule`;
const preferences = `${visit}_body_preferences`;
const copy = demoContent.form;

export function DemoFormScreen() {
  const [route, setRoute] = useState<string>(copy.routeOptions[0].value);
  const [morning, setMorning] = useState(true);

  return (
    <section data-component={component} data-source-component="DemoFormScreen" className={styles.screen}
      data-slot="screen" aria-label={copy.title}>
      <form
        data-component={`${component}_form`}
        className={styles.screen}
        data-slot="screen"
        onSubmit={(event) => event.preventDefault()}
        onReset={() => { setRoute(copy.routeOptions[0].value); setMorning(true); }}
      >
        <div data-component={`${component}_form_columns`} className={styles["form-columns"]} data-slot="form-columns">
          <DemoMark kind="content-card">
            <SurfaceCard
              title={copy.title}
              subtitle={copy.overview}
              animated={false}
              data-component={`${component}_form_columns_profile`}
              dataComponents={{ card: `${component}_form_columns_profile` }}
            >
              <FormSection data-component={profile} title={copy.profile}>
                <FormGrid data-component={`${profile}_body_grid`}>
                  <FormField data-component={`${profile}_body_grid_name`} htmlFor="demo-client-name" label={copy.customerName} required>
                    <FormTextInput data-component={`${profile}_body_grid_name_input`} id="demo-client-name"
                      defaultValue={demoContent.clients[0].name} required />
                  </FormField>
                  <FormField data-component={`${profile}_body_grid_contact`} htmlFor="demo-contact" label={copy.contact}>
                    <DemoMark kind="error-field">
                      <FormTextInput data-component={`${profile}_body_grid_contact_input`} id="demo-contact"
                        type="tel" defaultValue={demoContent.phone} error aria-describedby="demo-contact-error" />
                    </DemoMark>
                    <FormHelperText id="demo-contact-error" data-component={`${profile}_body_grid_contact_error`} tone="error">
                      {copy.contactRequired}
                    </FormHelperText>
                  </FormField>
                  <FormField data-component={`${profile}_body_grid_area`} htmlFor="demo-area" label={copy.area}>
                    <Input data-component={`${profile}_body_grid_area_input`} id="demo-area" variant="v3"
                      placeholder={copy.areaPlaceholder} defaultValue={demoContent.clients[0].area} />
                  </FormField>
                  <FormField data-component={`${profile}_body_grid_route`} htmlFor="demo-route" label={copy.route}>
                    <FormNativeSelect data-component={`${profile}_body_grid_route_select`} id="demo-route"
                      options={copy.routeOptions} value={route} onValueChange={setRoute} />
                  </FormField>
                </FormGrid>
                <FormField data-component={`${profile}_body_reference`} htmlFor="demo-reference" label={copy.referenceLabel}>
                  <FormTextInput data-component={`${profile}_body_reference_input`} id="demo-reference"
                    defaultValue={demoContent.detail.reference} disabled />
                </FormField>
              </FormSection>
            </SurfaceCard>
          </DemoMark>
          <DemoMark kind="content-card">
            <Card variant="v3" data-component={`${component}_form_columns_visit`}>
              <CardContent data-component={`${component}_form_columns_visit_content`} className={styles["detail-content"]} data-slot="detail-content">
                <FormSection data-component={visit} title={copy.visit} description={copy.visitOverview}>
                  <FormGrid data-component={`${visit}_body_grid`}>
                    <FormField data-component={`${visit}_body_grid_hours`} htmlFor="demo-hours" label={copy.hours}>
                      <DemoMark kind="error-field">
                        <Input data-component={`${visit}_body_grid_hours_input`} id="demo-hours"
                          error aria-invalid="true" aria-describedby="demo-hours-error" />
                      </DemoMark>
                      <FormHelperText id="demo-hours-error" data-component={`${visit}_body_grid_hours_error`} tone="error">
                        {copy.timeRequired}
                      </FormHelperText>
                    </FormField>
                    <FormField data-component={`${visit}_body_grid_provider`} htmlFor="demo-provider" label={copy.provider}>
                      <DemoMark kind="error-field">
                        <Select>
                          <SelectTrigger data-component={`${visit}_body_grid_provider_trigger`} id="demo-provider"
                            aria-invalid="true" aria-describedby="demo-provider-error">
                            <SelectValue placeholder={copy.providerPlaceholder} />
                          </SelectTrigger>
                          <SelectContent data-component={`${visit}_body_grid_provider_options`}>
                            {copy.providerOptions.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </DemoMark>
                      <FormHelperText id="demo-provider-error" data-component={`${visit}_body_grid_provider_error`} tone="error">
                        {copy.providerRequired}
                      </FormHelperText>
                    </FormField>
                    <FormField data-component={`${visit}_body_grid_contact`} htmlFor="demo-fixed-contact" label={copy.contact}>
                      <Input data-component={`${visit}_body_grid_contact_input`} id="demo-fixed-contact"
                        variant="v3-pill" type="tel" defaultValue={demoContent.phone} disabled />
                    </FormField>
                  </FormGrid>
                  <FormField data-component={`${visit}_body_notes`} htmlFor="demo-notes" label={copy.notes}>
                    <Textarea data-component={`${visit}_body_notes_input`} id="demo-notes" defaultValue={copy.note} />
                  </FormField>
                  <div data-component={preferences} data-slot="dialog-fields" className={styles["dialog-fields"]}>
                    <Label data-component={`${preferences}_consent`} className={styles["action-row"]} data-slot="action-row">
                      <Checkbox data-component={`${preferences}_consent_checkbox`} />
                      {copy.consent}
                    </Label>
                    <Label data-component={`${preferences}_reminders`} className={styles["action-row"]} data-slot="action-row">
                      <Switch data-component={`${preferences}_reminders_switch`} defaultChecked />
                      {copy.notification}
                    </Label>
                    <Label data-component={`${preferences}_fixed`} className={styles["action-row"]} data-slot="action-row">
                      <Switch data-component={`${preferences}_fixed_switch`} defaultChecked disabled />
                      {copy.fixedNotification}
                    </Label>
                    <div className={styles["action-row"]} data-slot="action-row">
                      <FormChip data-component={`${preferences}_morning`} selected={morning} onClick={() => setMorning(!morning)}>
                        {copy.window}
                      </FormChip>
                    </div>
                  </div>
                </FormSection>
              </CardContent>
            </Card>
          </DemoMark>
        </div>
        <div data-component={`${component}_form_actions`} className={styles.pagination} data-slot="pagination">
          <Button type="reset" variant="outline" data-component={`${component}_form_actions_cancel`}>{demoContent.actions.cancel}</Button>
          <Button type="submit" variant="positive" data-component={`${component}_form_actions_submit`}>{copy.submit}</Button>
        </div>
      </form>
    </section>
  );
}
