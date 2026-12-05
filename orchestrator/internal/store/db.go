package store

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/glebarez/sqlite"
	"github.com/stream-kit/orchestrator/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type Store struct {
	DB          *gorm.DB
	inventoryDB *gorm.DB
}

func New(dbPath string) (*Store, error) {
	dir := filepath.Dir(dbPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return nil, fmt.Errorf("create db directory: %w", err)
	}

	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("get sql.DB: %w", err)
	}
	sqlDB.SetMaxOpenConns(1)
	initialized := false
	defer func() {
		if !initialized {
			_ = sqlDB.Close()
		}
	}()

	// SQLite pragmas
	for _, statement := range []string{"PRAGMA journal_mode=WAL", "PRAGMA busy_timeout=5000"} {
		if err := db.Exec(statement).Error; err != nil {
			return nil, fmt.Errorf("initialize database: %w", err)
		}
	}

	// Auto-migrate
	if err := db.AutoMigrate(&model.App{}, &model.OperationLog{}, &model.StreamSession{}, &model.UploadArchive{}, &model.ExhibitionBinding{}); err != nil {
		return nil, fmt.Errorf("auto migrate: %w", err)
	}
	// Backfill the pre-generation schema exactly once. Subsequent ownership
	// changes store the new revision and generation in the same durable write.
	if err := db.Model(&model.StreamSession{}).Where("control_epoch = 0").Update("control_epoch", gorm.Expr("CASE WHEN revision > 0 THEN revision ELSE 1 END")).Error; err != nil {
		return nil, fmt.Errorf("migrate control epoch: %w", err)
	}

	inventory, err := openInventoryReader(dbPath)
	if err != nil {
		return nil, fmt.Errorf("open application inventory reader: %w", err)
	}
	initialized = true
	return &Store{DB: db, inventoryDB: inventory}, nil
}

// Inventory reads observe committed WAL snapshots without queuing behind
// writes. In-memory databases use the original connection.
func openInventoryReader(dbPath string) (*gorm.DB, error) {
	if dbPath == "" || dbPath == ":memory:" {
		return nil, nil
	}
	var source *url.URL
	if strings.HasPrefix(dbPath, "file:") {
		var err error
		source, err = url.Parse(dbPath)
		if err != nil {
			return nil, err
		}
	} else {
		absolute, err := filepath.Abs(dbPath)
		if err != nil {
			return nil, err
		}
		path := filepath.ToSlash(absolute)
		if !strings.HasPrefix(path, "/") {
			path = "/" + path
		}
		source = &url.URL{Scheme: "file", Path: path}
	}
	query := source.Query()
	if source.Opaque == ":memory:" || query.Get("mode") == "memory" {
		return nil, nil
	}
	query.Set("mode", "ro")
	query.Set("cache", "private")
	source.RawQuery = query.Encode()
	reader, err := gorm.Open(sqlite.Open(source.String()), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		return nil, err
	}
	pool, err := reader.DB()
	if err != nil {
		return nil, err
	}
	pool.SetMaxOpenConns(1)
	return reader, nil
}

func (s *Store) Close() error {
	var readErr error
	if s.inventoryDB != nil {
		readErr = closeDB(s.inventoryDB)
	}
	return errors.Join(readErr, closeDB(s.DB))
}

func closeDB(db *gorm.DB) error {
	sqlDB, err := db.DB()
	if err != nil {
		return err
	}
	return sqlDB.Close()
}
