const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

/**
 * Prescripteur : dossier déposé via le formulaire public, un logiciel tiers (jeton) ou en interne.
 * Le mot de passe et la clé de récupération ne sont stockés que hachés et ne sortent jamais en JSON.
 */
const Prescripteur = sequelize.define(
  'Prescripteur',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    reference: { type: DataTypes.STRING(20), allowNull: false },
    est_representant: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    nom: { type: DataTypes.STRING(150), allowNull: false },
    prenom: { type: DataTypes.STRING(150), allowNull: false },
    email: { type: DataTypes.STRING(190), allowNull: false },
    numero_nif: { type: DataTypes.STRING(50), allowNull: false },
    numero_abonnement: { type: DataTypes.STRING(100), allowNull: true },
    telephone: { type: DataTypes.STRING(50), allowNull: true },
    siege_activites: { type: DataTypes.STRING(500), allowNull: false },
    adresse_personnelle: { type: DataTypes.STRING(500), allowNull: false },
    mot_de_passe_hash: { type: DataTypes.STRING(255), allowNull: true },
    cle_recuperation_hash: { type: DataTypes.STRING(255), allowNull: true },
    piece_identite_public_id: { type: DataTypes.STRING(255), allowNull: false },
    piece_identite_nom: { type: DataTypes.STRING(255), allowNull: false },
    piece_identite_taille: { type: DataTypes.INTEGER, allowNull: false },
    piece_validite_debut: { type: DataTypes.DATEONLY, allowNull: false },
    piece_validite_fin: { type: DataTypes.DATEONLY, allowNull: false },
    statut: {
      type: DataTypes.ENUM('en_attente', 'approuve', 'rejete'),
      allowNull: false,
      defaultValue: 'en_attente'
    },
    motif_rejet: { type: DataTypes.TEXT, allowNull: true },
    source: { type: DataTypes.ENUM('public', 'api', 'interne'), allowNull: false },
    source_client: { type: DataTypes.STRING(100), allowNull: true },
    cree_par_id: { type: DataTypes.INTEGER, allowNull: true },
    traite_par_id: { type: DataTypes.INTEGER, allowNull: true },
    traite_le: { type: DataTypes.DATE, allowNull: true }
  },
  {
    tableName: 'tbl_prescripteurs',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at'
  }
);

Prescripteur.prototype.toJSON = function toJSON() {
  const { mot_de_passe_hash, cle_recuperation_hash, piece_identite_public_id, ...json } = this.get({ plain: true });
  return json;
};

module.exports = Prescripteur;
