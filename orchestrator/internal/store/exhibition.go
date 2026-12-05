package store

import (
	"github.com/stream-kit/orchestrator/internal/model"
)

func (s *Store) ExhibitionDevice() (string, error) {
	var binding model.ExhibitionBinding
	result := s.DB.Where("id = ?", 1).Limit(1).Find(&binding)
	return binding.DeviceID, result.Error
}

func (s *Store) SaveExhibitionDevice(deviceID string) error {
	return s.DB.Save(&model.ExhibitionBinding{ID: 1, DeviceID: deviceID}).Error
}
