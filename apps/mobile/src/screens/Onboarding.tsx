import { DAILY_MINUTES, GOALS, TARGET_BANDS, VARIETIES, type Goal } from "@ai-tutor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAction, useApi, useMe } from "../state";
import { Button, Card, ErrorText, Field, Options, Screen, type IconName } from "../ui";

const GOAL_ICON: Record<Goal, IconName> = { ielts: "book", interview: "briefcase", everyday: "chat" };

const NO_BAND = 0;

export function Onboarding() {
  const { t } = useTranslation();
  const api = useApi();
  const { me, refresh } = useMe();
  const [name, setName] = useState(me.display_name ?? "");
  const [goal, setGoal] = useState<Goal>(me.profile.goal ?? "ielts");
  const [exam, setExam] = useState(me.profile.exam_date ?? "");
  const [band, setBand] = useState<number>(me.profile.target_band ?? NO_BAND);
  const [lang, setLang] = useState(me.profile.first_language ?? "");
  const [variety, setVariety] = useState<(typeof VARIETIES)[number]>(me.target_variety ?? "international");
  const [daily, setDaily] = useState(me.profile.daily_minutes || 10);
  const { busy, error, run } = useAction();
  const examOk = exam === "" || /^\d{4}-\d{2}-\d{2}$/.test(exam);

  const save = () =>
    void run(async () => {
      await api.patchProfile({
        ...(name.trim() ? { display_name: name.trim() } : {}),
        goal,
        exam_date: goal === "ielts" && exam ? exam : null,
        target_band: goal === "ielts" && band !== NO_BAND ? band : null,
        ...(lang.trim() ? { first_language: lang.trim().slice(0, 40) } : {}),
        target_variety: variety,
        daily_minutes: daily,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        onboarding_done: true,
      });
      await refresh();
    });

  return (
    <Screen>
      <Card>
        <Field label={t("onboarding.name")} value={name} onChangeText={setName} maxLength={80} />
      </Card>
      <Card>
        <Options
          label={t("onboarding.goal")}
          options={GOALS}
          value={goal}
          onChange={setGoal}
          render={(g) => t(`onboarding.goals.${g}`)}
          icons={(g) => GOAL_ICON[g]}
        />
        {goal === "ielts" && (
          <>
            <Field
              label={`${t("onboarding.examDate")} (YYYY-MM-DD)`}
              value={exam}
              onChangeText={setExam}
              maxLength={10}
              keyboardType="numbers-and-punctuation"
            />
            <Options
              label={t("onboarding.targetBand")}
              options={[NO_BAND, ...TARGET_BANDS]}
              value={band}
              onChange={setBand}
              render={(b) => (b === NO_BAND ? "–" : b.toFixed(1))}
            />
          </>
        )}
      </Card>
      <Card>
        <Field label={t("onboarding.firstLanguage")} value={lang} onChangeText={setLang} maxLength={40} />
        <Options
          label={t("onboarding.variety")}
          options={VARIETIES}
          value={variety}
          onChange={setVariety}
          render={(v) => t(`onboarding.varieties.${v}`)}
        />
        <Options
          label={t("onboarding.dailyMinutes")}
          options={DAILY_MINUTES}
          value={daily}
          onChange={setDaily}
        />
      </Card>
      <Button
        large
        iconRight="arrowRight"
        title={t("onboarding.save")}
        disabled={busy || !examOk}
        onPress={save}
      />
      {error && <ErrorText>{error}</ErrorText>}
    </Screen>
  );
}
