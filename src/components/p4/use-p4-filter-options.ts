import { useRef, useState } from "react";
import { useP4Pick } from "@/state/p4-context";

/** Both history and shelves mount per connection. Only publish options for the requested owner. */
export function useP4FilterOptions(user: string) {
  const { listUsers, listClients } = useP4Pick(["listUsers", "listClients"]);
  const [users, setUsers] = useState<string[]>([]);
  const [clients, setClients] = useState<{ owner: string; values: string[] } | null>(null);
  const loadedUsers = useRef(false);
  const requested = useRef<{ owner: string } | null>(null);

  function ensureUsers() {
    if (loadedUsers.current) return;
    loadedUsers.current = true;
    void listUsers().then(setUsers).catch(() => { loadedUsers.current = false; });
  }

  function ensureClients(owner = user) {
    if (!owner || requested.current?.owner === owner) return;
    const request = { owner };
    requested.current = request;
    void listClients(owner).then(values => {
      if (requested.current === request) setClients({ owner, values });
    }).catch(() => {
      if (requested.current === request) {
        requested.current = null;
        setClients(null);
      }
    });
  }

  return { users, clients: clients?.owner === user ? clients.values : [], ensureUsers, ensureClients };
}
