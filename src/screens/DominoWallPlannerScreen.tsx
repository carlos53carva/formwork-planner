import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { initDb, listItems, type ItemRow } from "../db/db";

type UnitMode = "metric" | "imperial";

const MAX_FILLER_IN = 11;
const MAX_FILLER_MM = MAX_FILLER_IN * 25.4;

function mmFromFeetInches(feetStr: string, inchesStr: string) {
  const ft = Number(feetStr || "0");
  const inch = Number(inchesStr || "0");
  if (!Number.isFinite(ft) || !Number.isFinite(inch)) return 0;
  return (ft * 12 + inch) * 25.4;
}

function roundMm(mm: number) {
  return Math.round(mm);
}

function groupKey(w: number, h: number, rental: number) {
  return `${roundMm(w)}x${roundMm(h)}|${rental ? "r" : "o"}`;
}

type PanelGroup = {
  width_mm: number;
  height_mm: number;
  is_rental: number; // 0/1
  unit_weight_kg: number;
  qty: number;
};

type LayerPlan = {
  layerIndex: number;
  panelHeight_mm: number;
  panelsUsed: { width_mm: number; qty: number; is_rental: number }[];
  fillerWidth_mm: number; // 0 if none
  ok: boolean;
  message?: string;
};

type WallPlan = {
  ok: boolean;
  wallLength_mm: number;
  wallHeight_mm: number;
  layers: LayerPlan[];
  topFillerHeight_mm: number;
  totalWeightKg: number;
  notes: string[];
};

function buildPanelGroups(items: ItemRow[]): PanelGroup[] {
  const panels = items.filter(
    (it) =>
      it.system_id === "peri_domino" &&
      it.category === "panel" &&
      it.width_mm > 0 &&
      it.height_mm > 0 &&
      it.available_qty > 0,
  );

  const map = new Map<string, PanelGroup>();

  for (const p of panels) {
    const key = groupKey(p.width_mm, p.height_mm, p.is_rental);
    const prev = map.get(key);
    const qty = Number(p.available_qty || 0);

    if (!prev) {
      map.set(key, {
        width_mm: p.width_mm,
        height_mm: p.height_mm,
        is_rental: p.is_rental,
        unit_weight_kg: Number(p.unit_weight_kg || 0),
        qty,
      });
    } else {
      prev.qty += qty;
    }
  }

  return Array.from(map.values());
}

function pickVerticalHeights(
  wallHeight: number,
  availableHeights: number[],
  maxTopFiller: number,
): { layers: number[]; topFiller: number; ok: boolean; note?: string } {
  const heights = [...new Set(availableHeights)]
    .filter((h) => h > 0)
    .sort((a, b) => b - a);

  if (heights.length === 0) {
    return {
      layers: [],
      topFiller: wallHeight,
      ok: false,
      note: "No panel heights found in inventory.",
    };
  }

  // Use a ref-style holder so TS can safely narrow after the loops
  const bestRef: { current: { layers: number[]; topFiller: number } | null } = {
    current: null,
  };

  function consider(layers: number[]) {
    const sum = layers.reduce((s, x) => s + x, 0);
    if (sum > wallHeight) return;

    const topFiller = wallHeight - sum;
    if (topFiller > maxTopFiller) return;

    const best = bestRef.current;
    if (!best) {
      bestRef.current = { layers: [...layers], topFiller };
      return;
    }

    // better if fewer layers
    if (layers.length < best.layers.length) {
      bestRef.current = { layers: [...layers], topFiller };
      return;
    }

    // if same layers, smaller filler
    if (layers.length === best.layers.length && topFiller < best.topFiller) {
      bestRef.current = { layers: [...layers], topFiller };
    }
  }

  // Try 1..4 layers, repetitions allowed
  for (const h1 of heights) consider([h1]);
  for (const h1 of heights) for (const h2 of heights) consider([h1, h2]);
  for (const h1 of heights)
    for (const h2 of heights) for (const h3 of heights) consider([h1, h2, h3]);
  for (const h1 of heights)
    for (const h2 of heights)
      for (const h3 of heights)
        for (const h4 of heights) consider([h1, h2, h3, h4]);

  const best = bestRef.current;

  if (!best) {
    return {
      layers: [],
      topFiller: wallHeight,
      ok: false,
      note: `Cannot reach wall height with top filler <= ${Math.round(
        maxTopFiller,
      )} mm. Add another panel height to inventory or allow larger filler.`,
    };
  }

  // Prefer using taller layers first (cosmetic)
  best.layers.sort((a: number, b: number) => b - a);

  return { layers: best.layers, topFiller: best.topFiller, ok: true };
}

function planOneLayerHorizontal(
  wallLength: number,
  layerHeight: number,
  groups: PanelGroup[],
  allowRental: boolean,
  maxFillerWidth: number,
): {
  used: {
    width_mm: number;
    qty: number;
    is_rental: number;
    unit_weight_kg: number;
  }[];
  fillerWidth_mm: number;
  ok: boolean;
  message?: string;
} {
  let candidates = groups
    .filter(
      (g) => Math.round(g.height_mm) === Math.round(layerHeight) && g.qty > 0,
    )
    .filter((g) => allowRental || g.is_rental === 0);

  candidates.sort((a, b) => {
    if (a.is_rental !== b.is_rental) return a.is_rental - b.is_rental;
    return b.width_mm - a.width_mm;
  });

  if (candidates.length === 0) {
    return {
      used: [],
      fillerWidth_mm: wallLength,
      ok: false,
      message: `No panels of height ${Math.round(layerHeight)}mm available.`,
    };
  }

  let remaining = wallLength;
  const usedMap = new Map<
    string,
    { width_mm: number; qty: number; is_rental: number; unit_weight_kg: number }
  >();

  for (const p of candidates) {
    if (remaining <= 0) break;

    const canFit = Math.floor(remaining / p.width_mm);
    if (canFit <= 0) continue;

    const take = Math.min(canFit, Math.floor(p.qty));
    if (take <= 0) continue;

    remaining -= take * p.width_mm;

    const key = `${Math.round(p.width_mm)}|${p.is_rental}`;
    const prev = usedMap.get(key);

    if (!prev) {
      usedMap.set(key, {
        width_mm: p.width_mm,
        qty: take,
        is_rental: p.is_rental,
        unit_weight_kg: p.unit_weight_kg,
      });
    } else {
      prev.qty += take;
    }
  }

  if (remaining > 0 && remaining <= maxFillerWidth) {
    return {
      used: Array.from(usedMap.values()),
      fillerWidth_mm: remaining,
      ok: true,
    };
  }

  if (remaining > 0) {
    return {
      used: Array.from(usedMap.values()),
      fillerWidth_mm: remaining,
      ok: false,
      message: `Cannot fill remaining ${Math.round(
        remaining,
      )}mm with available panel widths (filler limit ${Math.round(
        maxFillerWidth,
      )}mm).`,
    };
  }

  return { used: Array.from(usedMap.values()), fillerWidth_mm: 0, ok: true };
}

export default function DominoWallPlannerScreen() {
  const [unitMode, setUnitMode] = useState<UnitMode>("metric");

  const [lenMm, setLenMm] = useState("3000");
  const [hMm, setHMm] = useState("2743"); // ~9ft default

  const [lenFt, setLenFt] = useState("10");
  const [lenIn, setLenIn] = useState("0");
  const [hFt, setHFt] = useState("9");
  const [hIn, setHIn] = useState("0");

  const [allowRental, setAllowRental] = useState(true);

  const [items, setItems] = useState<ItemRow[]>([]);
  const [plan, setPlan] = useState<WallPlan | null>(null);

  useEffect(() => {
    (async () => {
      try {
        await initDb();
        const rows = await listItems();
        setItems(rows);
      } catch (e: any) {
        Alert.alert("DB error", e?.message ?? String(e));
      }
    })();
  }, []);

  const panelGroups = useMemo(() => buildPanelGroups(items), [items]);

  function getWallDimsMm() {
    if (unitMode === "metric") {
      return {
        L: Number(lenMm || "0"),
        H: Number(hMm || "0"),
      };
    }
    return {
      L: mmFromFeetInches(lenFt, lenIn),
      H: mmFromFeetInches(hFt, hIn),
    };
  }

  async function onGenerate() {
    const { L, H } = getWallDimsMm();
    if (!Number.isFinite(L) || L <= 0)
      return Alert.alert("Invalid", "Wall length must be > 0.");
    if (!Number.isFinite(H) || H <= 0)
      return Alert.alert("Invalid", "Wall height must be > 0.");

    const heights = panelGroups
      .filter((g) => allowRental || g.is_rental === 0)
      .map((g) => Math.round(g.height_mm));

    const vertical = pickVerticalHeights(H, heights, MAX_FILLER_MM);

    if (!vertical.ok) {
      setPlan({
        ok: false,
        wallLength_mm: L,
        wallHeight_mm: H,
        layers: [],
        topFillerHeight_mm: H,
        totalWeightKg: 0,
        notes: [vertical.note ?? "Unable to create vertical plan."],
      });
      return;
    }

    const layers: LayerPlan[] = [];
    const notes: string[] = [];
    let totalKg = 0;

    vertical.layers.forEach((layerHeight, idx) => {
      const horiz = planOneLayerHorizontal(
        L,
        layerHeight,
        panelGroups,
        allowRental,
        MAX_FILLER_MM,
      );

      const layer: LayerPlan = {
        layerIndex: idx + 1,
        panelHeight_mm: layerHeight,
        panelsUsed: horiz.used.map((u) => ({
          width_mm: u.width_mm,
          qty: u.qty,
          is_rental: u.is_rental,
        })),
        fillerWidth_mm: horiz.fillerWidth_mm,
        ok: horiz.ok,
        message: horiz.message,
      };

      layers.push(layer);

      for (const u of horiz.used) totalKg += u.qty * u.unit_weight_kg;

      if (horiz.fillerWidth_mm > 0) {
        notes.push(
          `Layer ${idx + 1}: recommend plywood filler strip width ${Math.round(
            horiz.fillerWidth_mm,
          )}mm x height ${Math.round(layerHeight)}mm (max 11 in).`,
        );
      }

      if (!horiz.ok && horiz.message) {
        notes.push(`Layer ${idx + 1}: ${horiz.message}`);
      }
    });

    if (vertical.topFiller > 0) {
      notes.push(
        `Top filler needed: ${Math.round(
          vertical.topFiller,
        )}mm height across full wall length (max 11 in).`,
      );
    }

    setPlan({
      ok: layers.every((l) => l.ok) && vertical.ok,
      wallLength_mm: L,
      wallHeight_mm: H,
      layers,
      topFillerHeight_mm: vertical.topFiller,
      totalWeightKg: totalKg,
      notes,
    });
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.h1}>Wall Inputs</Text>

      <View style={styles.row}>
        <Pressable
          style={[styles.pill, unitMode === "metric" && styles.pillActive]}
          onPress={() => setUnitMode("metric")}
        >
          <Text
            style={[
              styles.pillText,
              unitMode === "metric" && styles.pillTextActive,
            ]}
          >
            Metric
          </Text>
        </Pressable>

        <Pressable
          style={[styles.pill, unitMode === "imperial" && styles.pillActive]}
          onPress={() => setUnitMode("imperial")}
        >
          <Text
            style={[
              styles.pillText,
              unitMode === "imperial" && styles.pillTextActive,
            ]}
          >
            Imperial
          </Text>
        </Pressable>
      </View>

      {unitMode === "metric" ? (
        <>
          <View style={styles.row}>
            <TextInput
              value={lenMm}
              onChangeText={setLenMm}
              keyboardType="numeric"
              placeholder="Wall length (mm)"
              style={[styles.input, styles.inputHalf]}
            />
            <TextInput
              value={hMm}
              onChangeText={setHMm}
              keyboardType="numeric"
              placeholder="Wall height (mm)"
              style={[styles.input, styles.inputHalf]}
            />
          </View>
          <Text style={styles.help}>
            Max filler is fixed at 11 in (~279mm).
          </Text>
        </>
      ) : (
        <>
          <View style={styles.row}>
            <TextInput
              value={lenFt}
              onChangeText={setLenFt}
              keyboardType="numeric"
              placeholder="Length ft"
              style={[styles.input, styles.inputThird]}
            />
            <TextInput
              value={lenIn}
              onChangeText={setLenIn}
              keyboardType="numeric"
              placeholder="Length in"
              style={[styles.input, styles.inputThird]}
            />
            <View style={{ flex: 1 }} />
          </View>

          <View style={styles.row}>
            <TextInput
              value={hFt}
              onChangeText={setHFt}
              keyboardType="numeric"
              placeholder="Height ft"
              style={[styles.input, styles.inputThird]}
            />
            <TextInput
              value={hIn}
              onChangeText={setHIn}
              keyboardType="numeric"
              placeholder="Height in"
              style={[styles.input, styles.inputThird]}
            />
            <View style={{ flex: 1 }} />
          </View>

          <Text style={styles.help}>Max filler is fixed at 11 in.</Text>
        </>
      )}

      <View style={styles.row}>
        <Pressable
          style={[styles.toggle, allowRental && styles.toggleOn]}
          onPress={() => setAllowRental((v) => !v)}
        >
          <Text style={[styles.toggleText, allowRental && styles.toggleTextOn]}>
            {allowRental
              ? "Rental allowed: YES"
              : "Rental allowed: NO (owned only)"}
          </Text>
        </Pressable>
      </View>

      <Pressable style={styles.btn} onPress={onGenerate}>
        <Text style={styles.btnText}>Generate Plan</Text>
      </Pressable>

      <Text style={styles.h1}>Result</Text>

      <Text style={styles.meta}>
        Inventory DOMINO panels found:{" "}
        {panelGroups.reduce((s, g) => s + g.qty, 0)} (groups:{" "}
        {panelGroups.length})
      </Text>

      {!plan ? (
        <Text style={styles.help}>Enter wall size and tap Generate Plan.</Text>
      ) : (
        <View style={{ gap: 12 }}>
          <Text style={[styles.status, plan.ok ? styles.ok : styles.bad]}>
            {plan.ok
              ? "OK: Feasible with filler max 11 in"
              : "NOT OK: missing panels / too much remainder"}
          </Text>

          <Text style={styles.meta}>
            Wall: {Math.round(plan.wallLength_mm)}mm x{" "}
            {Math.round(plan.wallHeight_mm)}mm
          </Text>

          {plan.layers.map((l) => (
            <View key={l.layerIndex} style={styles.card}>
              <Text style={styles.cardTitle}>
                Layer {l.layerIndex} — Panel height{" "}
                {Math.round(l.panelHeight_mm)}mm
              </Text>

              {l.panelsUsed.length === 0 ? (
                <Text style={styles.cardMeta}>No panels placed.</Text>
              ) : (
                l.panelsUsed.map((p, i) => (
                  <Text key={i} style={styles.cardMeta}>
                    {p.qty} x {Math.round(p.width_mm)}mm wide (
                    {p.is_rental ? "rental" : "owned"})
                  </Text>
                ))
              )}

              {l.fillerWidth_mm > 0 && (
                <Text style={styles.warn}>
                  Filler width needed: {Math.round(l.fillerWidth_mm)}mm (max 11
                  in)
                </Text>
              )}

              {!l.ok && l.message && (
                <Text style={styles.badText}>{l.message}</Text>
              )}
            </View>
          ))}

          {plan.topFillerHeight_mm > 0 && (
            <Text style={styles.warn}>
              Top filler height: {Math.round(plan.topFillerHeight_mm)}mm (max 11
              in)
            </Text>
          )}

          <Text style={styles.meta}>
            Estimated panel weight: ~{Math.round(plan.totalWeightKg)} kg
          </Text>

          {plan.notes.length > 0 && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Notes</Text>
              {plan.notes.map((n, idx) => (
                <Text key={idx} style={styles.cardMeta}>
                  • {n}
                </Text>
              ))}
            </View>
          )}
        </View>
      )}

      <Text style={[styles.help, { marginTop: 16 }]}>
        v1 notes: This planner uses your inventory sizes. Next version will
        reserve quantities across layers so the plan can’t reuse the same panel
        count twice.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingBottom: 30, gap: 10 },
  h1: { fontSize: 18, fontWeight: "800", marginTop: 6 },
  row: { flexDirection: "row", gap: 10, alignItems: "center" },
  input: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "white",
    flex: 1,
  },
  inputHalf: { flex: 1 },
  inputThird: { flex: 1 },
  pill: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 999,
    paddingVertical: 10,
    alignItems: "center",
    backgroundColor: "white",
  },
  pillActive: { backgroundColor: "#111", borderColor: "#111" },
  pillText: { fontSize: 12, fontWeight: "800", color: "#111" },
  pillTextActive: { color: "white" },
  toggle: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    backgroundColor: "white",
  },
  toggleOn: { backgroundColor: "#111", borderColor: "#111" },
  toggleText: { fontWeight: "800", color: "#111" },
  toggleTextOn: { color: "white" },
  btn: {
    backgroundColor: "#0a7",
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  btnText: { color: "white", fontWeight: "900" },
  help: { opacity: 0.7, fontSize: 12, lineHeight: 16 },
  meta: { opacity: 0.75, fontSize: 13 },
  status: { padding: 10, borderRadius: 10, fontWeight: "900" },
  ok: { backgroundColor: "#d9f7ea" },
  bad: { backgroundColor: "#ffe3e3" },
  card: {
    borderWidth: 1,
    borderColor: "#eee",
    backgroundColor: "white",
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  cardTitle: { fontWeight: "900" },
  cardMeta: { opacity: 0.75 },
  warn: { marginTop: 6, fontWeight: "800", opacity: 0.85 },
  badText: { marginTop: 6, color: "#c00", fontWeight: "800" },
});
