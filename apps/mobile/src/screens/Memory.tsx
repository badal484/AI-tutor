import { formatDate, RETENTIONS, retentionKey, type LearningSettings, type MemoryView } from "@ai-tutor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { Show, useApi, useAsync } from "../state";
import {
  Bar,
  Button,
  Card,
  CardHead,
  colors,
  Divider,
  ErrorText,
  Field,
  Muted,
  Options,
  P,
  Pill,
  Screen,
  styles,
  Tile,
  Toggle,
  type Tone,
} from "../ui";

const STATUS_TONE: Record<string, Tone> = { open: "accent", practising: "warning", fixed: "success" };

export function Memory() {
  const { t } = useTranslation();
  const api = useApi();
  const m = useAsync(() => api.memory(), []);
  return (
    <Screen>
      <Card
        style={[styles.listRow, { backgroundColor: colors.primarySoft, borderColor: colors.primarySoft }]}
      >
        <Tile icon="brain" tone="brand" />
        <Muted style={[styles.grow, { color: colors.ink2 }]}>{t("memory.intro")}</Muted>
      </Card>
      <Show a={m}>{(d) => <MemoryBody view={d} reload={m.reload} />}</Show>
    </Screen>
  );
}

function MemoryBody({ view, reload }: { view: MemoryView; reload: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [settings, setSettings] = useState<LearningSettings>(view.settings);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const change = async (patch: Partial<LearningSettings>) => {
    setSaved(false);
    setError(null);
    try {
      setSettings(await api.learningSettings(patch));
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      {error && <ErrorText>{error}</ErrorText>}
      <Card>
        <CardHead title={t("memory.facts")} right={<Pill tone="muted">{String(view.facts.length)}</Pill>} />
        {view.facts.length === 0 && <Muted>{t("memory.noFacts")}</Muted>}
        {view.facts.map((f, i) =>
          editing === f.id ? (
            <View key={f.id} style={styles.gap}>
              {i > 0 && <Divider />}
              <Field label={t("memory.edit")} value={draft} onChangeText={setDraft} maxLength={80} />
              <View style={styles.row}>
                <Button
                  title={t("memory.save")}
                  onPress={() =>
                    void act(async () => {
                      await api.editFact(f.id, draft);
                      setEditing(null);
                    })
                  }
                />
                <Button kind="link" title={t("memory.cancel")} onPress={() => setEditing(null)} />
              </View>
            </View>
          ) : (
            <View key={f.id} style={styles.gap}>
              {i > 0 && <Divider />}
              <P style={styles.strong}>{f.text}</P>
              <View style={styles.row}>
                <Button
                  kind="chip"
                  icon="edit"
                  title={t("memory.edit")}
                  onPress={() => {
                    setEditing(f.id);
                    setDraft(f.text);
                  }}
                />
                <Button
                  kind="chip"
                  icon="trash"
                  color={colors.danger}
                  title={t("memory.delete")}
                  onPress={() => void act(() => api.deleteFact(f.id))}
                />
              </View>
            </View>
          ),
        )}
      </Card>
      <Card>
        <CardHead title={t("memory.mistakes")} />
        {view.mistakes.length === 0 && <Muted>{t("memory.noMistakes")}</Muted>}
        {view.mistakes.map((m, i) => (
          <View key={m.key} style={styles.gap}>
            {i > 0 && <Divider />}
            <View style={styles.between}>
              <Text style={[styles.strong, styles.grow, { fontSize: 15 }]}>{m.description}</Text>
              <Pill tone={STATUS_TONE[m.status] ?? "muted"}>{t(`memory.status.${m.status}`)}</Pill>
            </View>
            {m.example && (
              <P>
                <Text style={{ textDecorationLine: "line-through", color: colors.danger }}>
                  {m.example.said}
                </Text>
                {"  →  "}
                <Text style={{ color: colors.success, fontWeight: "700" }}>{m.example.better}</Text>
              </P>
            )}
            {m.next_review_at && m.status !== "fixed" && (
              <Muted>{t("memory.nextReview", { date: formatDate(m.next_review_at) })}</Muted>
            )}
          </View>
        ))}
      </Card>
      {view.skills.length > 0 && (
        <Card>
          <CardHead title={t("memory.skills")} />
          {view.skills.map((s) => (
            <View key={s.skill} style={{ gap: 6 }}>
              <View style={styles.between}>
                <P style={styles.grow}>{s.label}</P>
                <Muted>{t("memory.mastery", { percent: Math.round(s.mastery * 100) })}</Muted>
              </View>
              <View
                accessibilityRole="progressbar"
                accessibilityLabel={s.label}
                accessibilityValue={{ min: 0, max: 100, now: Math.round(s.mastery * 100) }}
              >
                <Bar value={s.mastery} color={s.mastery >= 0.8 ? colors.success : colors.primary} />
              </View>
            </View>
          ))}
        </Card>
      )}
      <Card>
        <CardHead
          title={t("memory.settings")}
          right={
            view.settings.level ? <Pill>{t("memory.level", { level: view.settings.level })}</Pill> : null
          }
        />
        <Options
          label={t("memory.strictness")}
          options={[0, 1, 2] as const}
          value={settings.strictness}
          onChange={(s) => void change({ strictness: s })}
          render={(s) => t(`memory.strictnessLevels.${s}`)}
        />
        <Options
          label={t("memory.retention")}
          options={RETENTIONS}
          value={settings.desired_retention as (typeof RETENTIONS)[number]}
          onChange={(r) => void change({ desired_retention: r })}
          render={(r) => t(retentionKey(r))}
        />
        <Toggle
          label={t("memory.rememberFacts")}
          value={settings.remember_facts}
          onChange={(v) => void change({ remember_facts: v })}
        />
        {saved && <Muted style={{ color: colors.success }}>{t("memory.saved")}</Muted>}
      </Card>
    </>
  );
}
