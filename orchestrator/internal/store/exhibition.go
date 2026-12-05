package store

import (
	"github.com/stream-kit/orchestrator/internal/model"
	"gorm.io/gorm"
)

func (s *Store) ExhibitionConfiguration() (model.ExhibitionConfiguration, error) {
	var binding model.ExhibitionBinding
	result := s.DB.Where("id = ?", 1).Limit(1).Find(&binding)
	config := model.ExhibitionConfiguration{DeviceID: binding.DeviceID, Revision: binding.Revision}
	if binding.DeviceID != "" {
		config.Name = binding.Name
		config.Startup = model.DefaultExhibitionStartup()
		if binding.AutoMicrophone != nil {
			config.Startup.AutoMicrophone = *binding.AutoMicrophone
		}
		if binding.MutePlayback != nil {
			config.Startup.MutePlayback = *binding.MutePlayback
		}
	}
	return config, result.Error
}

func (s *Store) SaveExhibitionConfiguration(config model.ExhibitionConfiguration, revoked ...*model.StreamSession) error {
	binding := &model.ExhibitionBinding{
		ID: 1, DeviceID: config.DeviceID, Revision: config.Revision, Name: config.Name,
		AutoMicrophone: &config.Startup.AutoMicrophone, MutePlayback: &config.Startup.MutePlayback,
	}
	return s.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Save(binding).Error; err != nil {
			return err
		}
		transaction := &Store{DB: tx}
		for _, record := range revoked {
			if err := transaction.UpsertStreamSession(record); err != nil {
				return err
			}
		}
		return nil
	})
}
