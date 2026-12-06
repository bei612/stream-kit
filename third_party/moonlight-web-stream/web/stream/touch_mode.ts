export type TouchMode = "direct" | "mouseRelative" | "localCursor"

export function touchPreference(value: unknown): TouchMode {
    return value === "mouseRelative" || value === "localCursor" ? value : "direct"
}

export function touchOptions(labels: { touch: string, trackpad: string, localCursor: string }) {
    return [
        { value: "direct", name: labels.touch },
        { value: "mouseRelative", name: labels.trackpad },
        { value: "localCursor", name: labels.localCursor },
    ]
}
