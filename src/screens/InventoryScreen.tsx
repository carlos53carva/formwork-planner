import * as ImagePicker from "expo-image-picker";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  adjustAvailableQty,
  initDb,
  listDamageLogs,
  listItems,
  moveToDamaged,
  type ItemRow,
} from "../db/db";

type ActionKind = "add" | "remove" | "damage" | "logs";

const SYSTEM_ORDER = ["peri_domino", "doka_frami", "filler"] as const;

const CATEGORY_ORDER = [
  "panel",
  "corner",
  "tie",
  "waler",
  "clamp",
  "connector",
  "alignment",
  "handling",
  "plywood",
  "lumber",
  "misc",
] as const;

function systemLabel(systemId: string) {
  if (systemId === "peri_domino") return "PERI DUO / DOMINO";
  if (systemId === "doka_frami") return "DOKA FRAMI";
  if (systemId === "filler") return "FILLER (wood)";
  return systemId;
}

function roundMm(v: number) {
  return Math.round(Number(v || 0));
}

function safeNum(v: any) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export default function InventoryScreen() {
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [search, setSearch] = useState("");

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [action, setAction] = useState<ActionKind>("add");
  const [selected, setSelected] = useState<ItemRow | null>(null);
  const [qtyStr, setQtyStr] = useState("1");

  // Damage fields
  const [damageNote, setDamageNote] = useState("");
  const [damagePhotoUri, setDamagePhotoUri] = useState<string | null>(null);

  // Logs
  const [logsLoading, setLogsLoading] = useState(false);
  const [logs, setLogs] = useState<
    {
      id: string;
      qty: number;
      note: string;
      photo_uri: string | null;
      created_at: string;
    }[]
  >([]);

  async function refresh() {
    const rows = await listItems();
    setItems(rows);
  }

  useEffect(() => {
    (async () => {
      try {
        await initDb();
        await refresh();
      } catch (e: any) {
        Alert.alert("DB error", e?.message ?? String(e));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const totals = useMemo(() => {
    let availableCount = 0;
    let damagedCount = 0;
    let availableWeightKg = 0;
    let totalWeightKg = 0;

    for (const it of items) {
      const a = safeNum(it.available_qty ?? 0);
      const d = safeNum(it.damaged_qty ?? 0);
      const w = safeNum(it.unit_weight_kg ?? 0);

      availableCount += a;
      damagedCount += d;
      availableWeightKg += a * w;
      totalWeightKg += (a + d) * w;
    }

    return {
      availableCount,
      damagedCount,
      availableWeightKg,
      totalWeightKg,
    };
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;

    return items.filter((it) => {
      const hay = `${it.system_id} ${it.category} ${it.name}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, search]);

  const sections = useMemo(() => {
    // group by system + category
    const map = new Map<
      string,
      { title: string; data: ItemRow[]; sys: string; cat: string }
    >();

    for (const it of filtered) {
      const key = `${it.system_id}__${it.category}`;
      if (!map.has(key)) {
        map.set(key, {
          title: `${systemLabel(it.system_id)} — ${it.category}`,
          data: [],
          sys: it.system_id,
          cat: it.category,
        });
      }
      map.get(key)!.data.push(it);
    }

    const arr = Array.from(map.values());

    // sort sections by preferred system/category ordering
    arr.sort((a, b) => {
      const sA = SYSTEM_ORDER.indexOf(a.sys as any);
      const sB = SYSTEM_ORDER.indexOf(b.sys as any);
      if (sA !== sB) return sA - sB;

      const cA = CATEGORY_ORDER.indexOf(a.cat as any);
      const cB = CATEGORY_ORDER.indexOf(b.cat as any);
      return cA - cB;
    });

    // sort items inside each section
    for (const sec of arr) {
      sec.data.sort((x, y) => x.name.localeCompare(y.name));
    }

    return arr;
  }, [filtered]);

  function openAction(it: ItemRow, kind: ActionKind) {
    setSelected(it);
    setAction(kind);
    setQtyStr("1");
    setDamageNote("");
    setDamagePhotoUri(null);
    setLogs([]);
    setModalOpen(true);

    if (kind === "logs") {
      (async () => {
        try {
          setLogsLoading(true);
          const rows = await listDamageLogs(it.id);
          setLogs(rows);
        } catch (e: any) {
          Alert.alert("Logs error", e?.message ?? String(e));
        } finally {
          setLogsLoading(false);
        }
      })();
    }
  }

  function closeModal() {
    setModalOpen(false);
    setSelected(null);
    setDamagePhotoUri(null);
    setDamageNote("");
    setLogs([]);
  }

  async function pickDamagePhoto() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          "Permission needed",
          "Please allow photo access to attach a picture.",
        );
        return;
      }

      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.7,
      });

      if (!res.canceled && res.assets?.[0]?.uri) {
        setDamagePhotoUri(res.assets[0].uri);
      }
    } catch (e: any) {
      Alert.alert("Photo error", e?.message ?? String(e));
    }
  }

  async function onConfirmAction() {
    if (!selected) return;

    const qty = Math.floor(Number(qtyStr));
    if (!Number.isFinite(qty) || qty <= 0) {
      Alert.alert("Invalid qty", "Qty must be a positive number.");
      return;
    }

    try {
      if (action === "add") {
        await adjustAvailableQty({ item_id: selected.id, delta: qty });
      } else if (action === "remove") {
        await adjustAvailableQty({ item_id: selected.id, delta: -qty });
      } else if (action === "damage") {
        const note = damageNote.trim();
        if (!note) {
          Alert.alert(
            "Missing note",
            "Please add a short note describing the damage.",
          );
          return;
        }
        await moveToDamaged({
          item_id: selected.id,
          qty,
          note,
          photo_uri: damagePhotoUri ?? null,
        });
      }

      await refresh();
      closeModal();
    } catch (e: any) {
      Alert.alert("Action failed", e?.message ?? String(e));
    }
  }

  const renderItem = ({ item }: { item: ItemRow }) => {
    const a = safeNum(item.available_qty ?? 0);
    const d = safeNum(item.damaged_qty ?? 0);
    const w = safeNum(item.unit_weight_kg ?? 0);
    const weightAvail = a * w;

    const dimParts: string[] = [];
    if (safeNum(item.width_mm) > 0)
      dimParts.push(`W ${roundMm(item.width_mm)}mm`);
    if (safeNum(item.height_mm) > 0)
      dimParts.push(`H ${roundMm(item.height_mm)}mm`);
    if (safeNum(item.length_mm) > 0)
      dimParts.push(`L ${roundMm(item.length_mm)}mm`);
    if (safeNum(item.thickness_mm) > 0)
      dimParts.push(`T ${roundMm(item.thickness_mm)}mm`);

    return (
      <View style={styles.card}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.cardTitle}>{item.name}</Text>
          <Text style={styles.cardMeta}>
            {item.is_rental ? "rental" : "owned"} · {w} kg/unit
          </Text>
          {dimParts.length > 0 && (
            <Text style={styles.cardMeta}>{dimParts.join(" · ")}</Text>
          )}

          <View style={styles.qtyRow}>
            <View style={styles.qtyBox}>
              <Text style={styles.qtyLabel}>Available</Text>
              <Text style={styles.qtyValue}>{a}</Text>
            </View>
            <View style={styles.qtyBox}>
              <Text style={styles.qtyLabel}>Damaged</Text>
              <Text style={styles.qtyValue}>{d}</Text>
            </View>
            <View style={styles.qtyBox}>
              <Text style={styles.qtyLabel}>Avail kg</Text>
              <Text style={styles.qtyValue}>{Math.round(weightAvail)}</Text>
            </View>
          </View>
        </View>

        <View style={styles.actionsCol}>
          <Pressable
            style={[styles.smallBtn, styles.btnAdd]}
            onPress={() => openAction(item, "add")}
          >
            <Text style={styles.smallBtnText}>+ Add</Text>
          </Pressable>
          <Pressable
            style={[styles.smallBtn, styles.btnRemove]}
            onPress={() => openAction(item, "remove")}
          >
            <Text style={styles.smallBtnText}>- Remove</Text>
          </Pressable>
          <Pressable
            style={[styles.smallBtn, styles.btnDamage]}
            onPress={() => openAction(item, "damage")}
          >
            <Text style={styles.smallBtnText}>Damage</Text>
          </Pressable>
          <Pressable
            style={[styles.smallBtn, styles.btnLogs]}
            onPress={() => openAction(item, "logs")}
          >
            <Text style={styles.smallBtnText}>Logs</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.header}>
        <Text style={styles.h1}>Inventory (mm only)</Text>

        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search (name, system, category)…"
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <View style={styles.summaryRow}>
          <Text style={styles.summaryText}>
            Available: {totals.availableCount} · Damaged: {totals.damagedCount}
          </Text>
          <Text style={styles.summaryText}>
            Avail weight: ~{Math.round(totals.availableWeightKg)} kg · Total: ~
            {Math.round(totals.totalWeightKg)} kg
          </Text>
        </View>
      </View>

      {loading ? (
        <View style={{ padding: 20 }}>
          <ActivityIndicator />
          <Text style={{ opacity: 0.7, marginTop: 8 }}>Loading inventory…</Text>
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(it) => it.id}
          renderItem={renderItem}
          renderSectionHeader={({ section }) => (
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{section.title}</Text>
            </View>
          )}
          contentContainerStyle={{ padding: 14, paddingBottom: 30 }}
          ListEmptyComponent={
            <Text style={{ opacity: 0.7, padding: 20 }}>No results.</Text>
          }
          stickySectionHeadersEnabled
        />
      )}

      <Modal
        visible={modalOpen}
        transparent
        animationType="fade"
        onRequestClose={closeModal}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {!selected
                ? "Edit"
                : action === "add"
                  ? `Add qty — ${selected.name}`
                  : action === "remove"
                    ? `Remove qty — ${selected.name}`
                    : action === "damage"
                      ? `Mark damaged — ${selected.name}`
                      : `Damage logs — ${selected.name}`}
            </Text>

            {action === "logs" ? (
              <>
                {logsLoading ? (
                  <Text style={{ opacity: 0.7, marginTop: 10 }}>
                    Loading logs…
                  </Text>
                ) : logs.length === 0 ? (
                  <Text style={{ opacity: 0.7, marginTop: 10 }}>
                    No damage logs yet.
                  </Text>
                ) : (
                  <View style={{ gap: 10, marginTop: 10, maxHeight: 360 }}>
                    {logs.slice(0, 20).map((l) => (
                      <View key={l.id} style={styles.logRow}>
                        <Text style={styles.logMeta}>
                          Qty {l.qty} · {l.created_at}
                        </Text>
                        <Text style={styles.logNote}>{l.note}</Text>
                        {l.photo_uri ? (
                          <Image
                            source={{ uri: l.photo_uri }}
                            style={{
                              height: 120,
                              borderRadius: 10,
                              marginTop: 8,
                            }}
                            resizeMode="cover"
                          />
                        ) : null}
                      </View>
                    ))}
                  </View>
                )}

                <View style={styles.modalButtons}>
                  <Pressable
                    style={[styles.modalBtn, styles.modalCancel]}
                    onPress={closeModal}
                  >
                    <Text style={styles.modalBtnText}>Close</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Text style={styles.modalHelp}>
                  Qty affects AVAILABLE on site. Damage also creates a log.
                </Text>

                <TextInput
                  value={qtyStr}
                  onChangeText={setQtyStr}
                  keyboardType="numeric"
                  placeholder="Qty"
                  style={styles.modalInput}
                />

                {action === "damage" && (
                  <>
                    <TextInput
                      value={damageNote}
                      onChangeText={setDamageNote}
                      placeholder="Damage note (short description)"
                      style={styles.modalInput}
                    />

                    <View
                      style={{
                        flexDirection: "row",
                        gap: 10,
                        alignItems: "center",
                      }}
                    >
                      <Pressable
                        style={[styles.modalBtn, styles.modalSecondary]}
                        onPress={pickDamagePhoto}
                      >
                        <Text style={styles.modalBtnText}>
                          {damagePhotoUri ? "Change photo" : "Add photo"}
                        </Text>
                      </Pressable>

                      {damagePhotoUri ? (
                        <Text
                          style={{ opacity: 0.7, flex: 1 }}
                          numberOfLines={1}
                        >
                          Photo attached
                        </Text>
                      ) : (
                        <Text style={{ opacity: 0.5, flex: 1 }}>Optional</Text>
                      )}
                    </View>

                    {damagePhotoUri ? (
                      <Image
                        source={{ uri: damagePhotoUri }}
                        style={{ height: 140, borderRadius: 12, marginTop: 10 }}
                        resizeMode="cover"
                      />
                    ) : null}
                  </>
                )}

                <View style={styles.modalButtons}>
                  <Pressable
                    style={[styles.modalBtn, styles.modalCancel]}
                    onPress={closeModal}
                  >
                    <Text style={styles.modalBtnText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.modalBtn, styles.modalConfirm]}
                    onPress={onConfirmAction}
                  >
                    <Text style={styles.modalBtnText}>Confirm</Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    padding: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
    backgroundColor: "white",
    gap: 10,
  },
  h1: { fontSize: 18, fontWeight: "900" },

  search: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "white",
  },

  summaryRow: { gap: 2 },
  summaryText: { opacity: 0.75, fontSize: 13 },

  sectionHeader: {
    paddingTop: 14,
    paddingBottom: 8,
    backgroundColor: "#fafafa",
  },
  sectionTitle: { fontWeight: "900", opacity: 0.85 },

  card: {
    flexDirection: "row",
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#eee",
    backgroundColor: "white",
    marginBottom: 10,
    alignItems: "flex-start",
  },
  cardTitle: { fontSize: 15, fontWeight: "900" },
  cardMeta: { fontSize: 12, opacity: 0.7 },

  qtyRow: { flexDirection: "row", gap: 10, marginTop: 6, flexWrap: "wrap" },
  qtyBox: {
    borderWidth: 1,
    borderColor: "#eee",
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 10,
    minWidth: 90,
  },
  qtyLabel: { fontSize: 11, opacity: 0.6, fontWeight: "800" },
  qtyValue: { fontSize: 15, fontWeight: "900", marginTop: 2 },

  actionsCol: { gap: 8 },
  smallBtn: {
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    alignItems: "center",
    minWidth: 88,
  },
  smallBtnText: { color: "white", fontWeight: "900", fontSize: 12 },
  btnAdd: { backgroundColor: "#0a7" },
  btnRemove: { backgroundColor: "#444" },
  btnDamage: { backgroundColor: "#e67e22" },
  btnLogs: { backgroundColor: "#2d6cdf" },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    justifyContent: "center",
    padding: 16,
  },
  modalCard: {
    backgroundColor: "white",
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: "#eee",
    gap: 10,
  },
  modalTitle: { fontWeight: "900", fontSize: 16 },
  modalHelp: { opacity: 0.7, fontSize: 12, lineHeight: 16 },

  modalInput: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "white",
  },

  modalButtons: { flexDirection: "row", gap: 10, marginTop: 4 },
  modalBtn: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  modalCancel: { backgroundColor: "#666" },
  modalConfirm: { backgroundColor: "#0a7" },
  modalSecondary: { backgroundColor: "#2d6cdf" },
  modalBtnText: { color: "white", fontWeight: "900" },

  logRow: {
    borderWidth: 1,
    borderColor: "#eee",
    borderRadius: 12,
    padding: 10,
    backgroundColor: "white",
  },
  logMeta: { fontSize: 12, opacity: 0.7, fontWeight: "800" },
  logNote: { marginTop: 4, fontWeight: "800" },
});
