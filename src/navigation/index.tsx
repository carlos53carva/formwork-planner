import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import React from "react";
import HeaderLogo from "../components/HeaderLogo";
import DominoWallPlannerScreen from "../screens/DominoWallPlannerScreen";
import HomeScreen from "../screens/HomeScreen";
import InventoryScreen from "../screens/InventoryScreen";

export type RootStackParamList = {
  Home: undefined;
  Inventory: undefined;
  DominoWallPlanner: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

export default function AppNavigator() {
  return (
    <NavigationContainer>
      <Stack.Navigator
        screenOptions={{
          headerLeft: () => <HeaderLogo />,
          headerTitle: "",
          headerShadowVisible: false,
          headerStyle: {
            backgroundColor: "#fff",
          },
        }}
      >
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Inventory" component={InventoryScreen} />
        <Stack.Screen
          name="DominoWallPlanner"
          component={DominoWallPlannerScreen}
          options={{ title: "DOMINO Wall Planner" }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
