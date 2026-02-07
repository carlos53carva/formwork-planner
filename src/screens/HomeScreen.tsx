import { useNavigation } from "@react-navigation/native";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export default function HomeScreen() {
  const navigation = useNavigation<any>();

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Formwork Planner</Text>

      <Pressable
        style={styles.button}
        onPress={() => navigation.navigate("Inventory")}
      >
        <Text style={styles.buttonText}>Inventory</Text>
      </Pressable>

      <Pressable
        style={styles.button}
        onPress={() => navigation.navigate("DominoWallPlanner")}
      >
        <Text style={styles.buttonText}>DOMINO Wall Planner</Text>
      </Pressable>

      <Pressable style={[styles.button, styles.disabled]}>
        <Text style={styles.buttonText}>FRAMI Shaft Planner (next)</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 20,
    justifyContent: "center",
    gap: 16,
  },
  title: {
    fontSize: 22,
    fontWeight: "800",
    marginBottom: 24,
    textAlign: "center",
  },
  button: {
    paddingVertical: 16,
    borderRadius: 14,
    backgroundColor: "#111",
    alignItems: "center",
  },
  buttonText: {
    color: "white",
    fontSize: 16,
    fontWeight: "700",
  },
  disabled: {
    backgroundColor: "#999",
  },
});
