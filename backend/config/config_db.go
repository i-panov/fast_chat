package config

type DatabaseConfig struct {
	Path string `yaml:"path"`
}

type UploadsConfig struct {
	Dir                    string `yaml:"dir"`
	MaxFileBytes           int64  `yaml:"max_file_bytes"`
	MaxUnattachedFileBytes int64  `yaml:"max_unattached_file_bytes"`
	MaxUserStorageBytes    int64  `yaml:"max_user_storage_bytes"`
}
