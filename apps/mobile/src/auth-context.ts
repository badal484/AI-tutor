import { unconfiguredAuth, type AuthClient } from "@ai-tutor/core";
import { createContext, useContext } from "react";

export const AuthContext = createContext<AuthClient>(unconfiguredAuth);
export const useAuth = () => useContext(AuthContext);
