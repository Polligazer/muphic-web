import { useContext } from "react";
import { PlayerContext, type PlayerContextValue } from "./playerContextStore";

export function usePlayer(): PlayerContextValue {
  const context = useContext(PlayerContext);
  if (!context) throw new Error("usePlayer must be used within PlayerProvider.");
  return context;
}
