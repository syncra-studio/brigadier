// The navigation shell mounts this once: it opens the page the drawer asked for.
import { StackActions, useNavigation } from "@react-navigation/native";
import { useEffect, useSyncExternalStore } from "react";
import { scheduledPage } from "./open";

export function ScheduledNavigation() {
  const navigation = useNavigation();
  const page = useSyncExternalStore(scheduledPage.subscribe, scheduledPage.get);
  useEffect(() => {
    if (!page) return;
    scheduledPage.set(false);
    navigation.dispatch(StackActions.push("scheduled"));
  }, [page]);
  return null;
}
