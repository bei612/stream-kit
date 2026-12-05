package store

import "github.com/stream-kit/orchestrator/internal/model"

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

func (s *Store) SaveExhibitionConfiguration(config model.ExhibitionConfiguration) error {
	return s.DB.Save(&model.ExhibitionBinding{
		ID: 1, DeviceID: config.DeviceID, Revision: config.Revision, Name: config.Name,
		AutoMicrophone: &config.Startup.AutoMicrophone, MutePlayback: &config.Startup.MutePlayback,
	}).Error
}
