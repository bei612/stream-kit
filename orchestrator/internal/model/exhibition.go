package model

// ExhibitionBinding is the single workstation-wide choice for future admissions.
// DeviceID is a public fingerprint, never the Android credential.
type ExhibitionBinding struct {
	ID       uint `gorm:"primaryKey"`
	DeviceID string
}
