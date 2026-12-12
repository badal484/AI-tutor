import { formatDate, RETENTIONS, retentionKey, type LearningSettings, type MemoryView } from "@ai-tutor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { Show, useApi, useAsync } from "../state";
import { Button, Card, colors, ErrorText, Field, H2, Muted, Options, P, Screen, styles, Toggle } from "../ui";

export function Memory() {
  const { t } = useTranslation();
  const api = useApi();
  const m = useAsync(() => api.memory(), []);
  return (
    <Screen>
      <Muted>{t("memory.intro")}</Muted>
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
        <H2>{t("memory.facts")}</H2>
        {view.facts.length === 0 && <Muted>{t("memory.noFacts")}</Muted>}
        {view.facts.map((f) =>
          editing === f.id ? (
            <View key={f.id} style={styles.gap}>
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
              <P>{f.text}</P>
              <View style={styles.row}>
                <Button
                  kind="link"
                  title={t("memory.edit")}
                  onPress={() => {
                    setEditing(f.id);
                    setDraft(f.text);
                  }}
                />
                <Button
                  kind="link"
                  title={t("memory.delete")}
                  onPress={() => void act(() => api.deleteFact(f.id))}
                />
              </View>
            </View>
          ),
        )}
      </Card>
      <Card>
        <H2>{t("memory.mistakes")}</H2>
        {view.mistakes.length === 0 && <Muted>{t("memory.noMistakes")}</Muted>}
        {view.mistakes.map((m) => (
          <View key={m.key} style={styles.gap}>
            <P>
              <Text style={{ fontWeight: "600" }}>{m.description}</Text>
              {m.example && (
                <>
                  {" · "}
                  <Text style={{ textDecorationLine: "line-through" }}>{m.example.said}</Text> →{" "}
                  {m.example.better}
                </>
              )}
            </P>
            <Muted>
              {t(`memory.status.${m.status}`)}
              {m.next_review_at &&
                m.status !== "fixed" &&
                ` · ${t("memory.nextReview", { date: formatDate(m.next_review_at) })}`}
            </Muted>
          </View>
        ))}
      </Card>
      {view.skills.length > 0 && (
        <Card>
          <H2>{t("memory.skills")}</H2>
          {view.skills.map((s) => (
            <View key={s.skill} style={styles.gap}>
              <P>{s.label}</P>
              <View
                accessibilityRole="progressbar"
                accessibilityLabel={s.label}
                accessibilityValue={{ min: 0, max: 100, now: Math.round(s.mastery * 100) }}
                style={{ height: 8, borderRadius: 4, backgroundColor: colors.selected }}
              >
                <View
                  style={{
                    height: 8,
                    borderRadius: 4,
                    width: `${Math.round(s.mastery * 100)}%`,
                    backgroundColor: colors.primary,
                  }}
                />
              </View>
            </View>
          ))}
        </Card>
      )}
      <Card>
        <H2>{t("memory.settings")}</H2>
        {view.settings.level && <P>{t("memory.level", { level: view.settings.level })}</P>}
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
        {saved && <Muted>{t("memory.saved")}</Muted>}
      </Card>
    </>
  );
}
