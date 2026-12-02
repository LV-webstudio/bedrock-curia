# S.P.Q.R. · System for Prompting, Querying & Reasoning

```mermaid
flowchart TB
    U["Request<br/>(demo studio)"] --> H

    subgraph L1["1 · Harness"]
        H["Director<br/>AgentCore Runtime · Amazon Nova<br/>limits: iterations · tokens · time"]
    end

    H -- "tool call" --> GW

    subgraph L2["2 · Gateway"]
        GW["AgentCore Gateway"] --> INT["REQUEST interceptor<br/>adds TRUSTED context:<br/>session counters · time ·<br/>requester permissions · Senate votoId"]
    end

    INT --> PE

    subgraph L3["3 · Policy (Cedar, ENFORCE)"]
        PE{"Policy Engine<br/>default: DENY"}
    end

    PE -- "allowed" --> L4
    PE -- "denied" --> X["✗ call never reaches a tool"]

    subgraph L4["4 · Tools (Lambda · imported roles · curia-limite boundary)"]
        T1["leer_s3<br/>demo/* only"]
        T2["citar_corpus<br/>CITECHECK · NO_EXISTE"]
        T3["elegir_modelo<br/>tribune: Micro · Lite · Pro"]
        T4["convocar_senado<br/>technical · prudent · ADVERSARY<br/>2 of 3 · adversary veto"]
        T5["proponer_accion<br/>→ PENDING"]
        T6["redactar_guion · proponer_imagen · subtitular<br/>→ PENDING"]
    end

    T4 -. "votoId stored in registry" .-> INT
    T5 --> P[("curia-propuestas<br/>PENDING")]
    T6 --> P
    P --> HU["👤 Human yes<br/>outside the agent"]

    NO["deploy · publish · pay · delete · send<br/><b>do not exist as tools</b>"]:::nope

    subgraph L5["5 · Around everything"]
        G["Guardrail<br/>secrets · sensitive data<br/>input + output"]
        B["Budgets + /curia/parada<br/>stop switch"]
        O["CloudWatch (KMS) +<br/>online evaluation"]
    end
    H <--> G
    B -. "stop" .-> H
    H -. "traces" .-> O

    classDef nope fill:#fde8e6,stroke:#a12a1f,color:#a12a1f
```

**Cómo se lee (en una línea por capa):**
1. **Harness:** el modelo piensa, con límites.
2. **Gateway:** el interceptor pone lo que el modelo NO puede escribir.
3. **Cedar:** decide si la llamada existe; por defecto, no.
4. **Herramientas:** ninguna es irreversible; lo serio solo se *propone*.
5. **Alrededor:** el Guardrail, el freno de gasto y el registro.

**C.U.R.I.A.** (*Cloud-Unified Reasoning & Inference Agents*) es el equipo: el Director, sus manos (las herramientas) y el Senado.
