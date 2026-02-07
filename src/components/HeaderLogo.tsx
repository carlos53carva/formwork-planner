import React from "react";
import { Image, StyleSheet, View } from "react-native";

export default function HeaderLogo() {
  return (
    <View style={styles.container}>
      <Image
        source={require("../../assets/images/logo-bockstael.png")}
        style={styles.logo}
        resizeMode="contain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingLeft: 6,
  },
  logo: {
    width: 120,
    height: 28,
  },
});
