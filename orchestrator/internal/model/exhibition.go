package model

// ExhibitionBinding stores the selected workstation tablet. Nil startup
// settings preserve the behavior of tablets bound before preferences existed.
type ExhibitionBinding struct {
	ID             uint `gorm:"primaryKey"`
	DeviceID       string
	Revision       uint64
	Name           string
	AutoMicrophone *bool
	MutePlayback   *bool
}

type ExhibitionStartup struct {
	AutoMicrophone bool `json:"auto_microphone"`
	MutePlayback   bool `json:"mute_playback"`
}

func DefaultExhibitionStartup() ExhibitionStartup {
	return ExhibitionStartup{AutoMicrophone: true, MutePlayback: true}
}

type ExhibitionSettings struct {
	Name    string            `json:"name"`
	Startup ExhibitionStartup `json:"startup"`
}

// ExhibitionConfiguration projects the public fingerprint and administrator's
// preferences. It never contains the tablet credential.
type ExhibitionConfiguration struct {
	DeviceID string `json:"device_id"`
	Revision uint64 `json:"revision"`
	ExhibitionSettings
}
